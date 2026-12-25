import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'treeSize', label: 'Tree Size', min: 0.85, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'market', label: 'Market', min: 0.3, max: 1, step: 0.05, defaultValue: 0.9 },
  { type: 'slider', key: 'crown', label: 'Crown (bare to leafy)', min: 0, max: 1, step: 0.05, defaultValue: 0.6 },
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

interface Things {
  ground: string;
  path: string;
  bark: string;
  leaf: string;
  grass: string;
  wood: string;
  white: string;
  red: string;
  blue: string;
  gold: string;
  green: string;
  plum: string;
  coal: string;
  clay: string;
  lamp: string;
}

// ── Patterns for cloth, mats, pots and trunks. `at` puts a point of the unit square in its place. ─────────

type Place = (x: number, y: number) => Dot;
type Weave = (pen: Pen, at: Place, colors: readonly string[], repeats: number) => void;

const patch = (pen: Pen, color: string, at: Place, ...corners: Dot[]) => pen.poly(color, corners.map(([x, y]) => at(x, y)), 0);
const grid = (across: number, down: number, draw: (x: number, y: number, i: number, j: number) => void) => {
  for (let j = 0; j < down; j++) for (let i = 0; i < across; i++) draw(i / across, j / down, i, j);
};

const WEAVES: readonly Weave[] = [
  // Zigzag
  (pen, at, [, a, b], n) => {
    for (const [y, color] of [[0.08, a], [0.5, b]] as const) {
      const line = (dy: number) => Array.from({ length: n * 2 + 1 }, (_, i): Dot => [i / (n * 2), y + dy + (i % 2) * 0.24]);
      patch(pen, color, at, ...line(0), ...line(0.18).reverse());
    }
  },
  // Triangles up and down
  (pen, at, [, a, b], n) => grid(n, 1, (x) => {
    patch(pen, a, at, [x, 0.94], [x + 0.5 / n, 0.08], [x + 1 / n, 0.94]);
    patch(pen, b, at, [x + 0.28 / n, 0.94], [x + 0.5 / n, 0.5], [x + 0.72 / n, 0.94]);
  }),
  // Dots in two sizes
  (pen, at, [, a, b], n) => grid(n, 2, (x, y, i, j) => {
    const [cx, cy] = [x + (j ? 0.75 : 0.25) / n, y + 0.25];
    const r = 0.3 / n;
    patch(pen, (i + j) % 2 ? a : b, at, ...Array.from({ length: 8 }, (_, k): Dot => [cx + Math.cos(k * 0.785) * r, cy + Math.sin(k * 0.785) * 0.17]));
  }),
  // Lozenges with an eye
  (pen, at, [, a, b, c], n) => grid(n, 1, (x) => {
    const m = x + 0.5 / n;
    for (const [k, color] of [[0.48, a], [0.32, b], [0.15, c]] as const) patch(pen, color, at, [m - k / n, 0.5], [m, 0.5 - k * 0.94], [m + k / n, 0.5], [m, 0.5 + k * 0.94]);
  }),
  // A chequer
  (pen, at, [, a, b], n) => grid(n * 2, 4, (x, y, i, j) => {
    if ((i + j) % 2) patch(pen, j % 2 ? a : b, at, [x, y], [x + 0.5 / n, y], [x + 0.5 / n, y + 0.25], [x, y + 0.25]);
  }),
  // Steps
  (pen, at, [, a, b], n) => grid(n, 1, (x) => {
    for (const [k, color] of [[0, a], [1, b], [2, a]] as const) {
      const h = (3 - k) / 3;
      patch(pen, color, at, [x + (k * 0.32) / n, 0.96 - h * 0.86], [x + ((k + 1) * 0.32) / n, 0.96 - h * 0.86], [x + ((k + 1) * 0.32) / n, 0.96], [x + (k * 0.32) / n, 0.96]);
    }
  }),
  // Broad and narrow stripes
  (pen, at, [, a, b], n) => grid(n, 1, (x) => {
    patch(pen, a, at, [x, 0], [x + 0.42 / n, 0], [x + 0.42 / n, 1], [x, 1]);
    patch(pen, b, at, [x + 0.62 / n, 0], [x + 0.74 / n, 0], [x + 0.74 / n, 1], [x + 0.62 / n, 1]);
  }),
  // Suns, half risen
  (pen, at, [, a, b, c], n) => grid(n, 2, (x, y, _, j) => {
    const m = x + (j ? 1 : 0.5) / n;
    if (m > 1 - 0.3 / n) return;
    for (const [k, color] of [[0.48, a], [0.32, b], [0.16, c]] as const) patch(pen, color, at, ...Array.from({ length: 7 }, (_, i): Dot => [m - (Math.cos((i / 6) * Math.PI) * k) / n, y + 0.48 - Math.sin((i / 6) * Math.PI) * k * 0.94]));
  }),
  // Combs
  (pen, at, [, a, b], n) => {
    patch(pen, a, at, [0, 0.42], [1, 0.42], [1, 0.58], [0, 0.58]);
    grid(n * 2, 1, (x, _, i) => patch(pen, i % 2 ? a : b, at, [x + 0.12 / n, i % 2 ? 0.1 : 0.58], [x + 0.36 / n, i % 2 ? 0.1 : 0.58], [x + 0.36 / n, i % 2 ? 0.42 : 0.9], [x + 0.12 / n, i % 2 ? 0.42 : 0.9]));
  },
  // Leaves in pairs
  (pen, at, [, a, b], n) => grid(n, 1, (x) => {
    const m = x + 0.5 / n;
    for (const [side, color] of [[-1, a], [1, b]] as const) {
      patch(pen, color, at, [m, 0.9], [m + (side * 0.46) / n, 0.5], [m + (side * 0.3) / n, 0.08], [m + (side * 0.06) / n, 0.4]);
    }
  }),
];

/** A piece of cloth, hanging or lying */
function drawCloth(pen: Pen, weave: number, colors: readonly string[], x: number, y: number, w: number, h: number, repeats = 4, lean = 0, rows = 1) {
  const at: Place = (px, py) => [x + px * w + py * lean, y + py * h];
  pen.poly(colors[0], [at(0, 0), at(1, 0), at(1, 1), at(0, 1)]);
  for (let row = 0; row < rows; row++) WEAVES[wrap(weave + row, WEAVES.length)](pen, (px, py) => at(px, (row + 0.06 + py * 0.88) / rows), colors, repeats);
}

// ── Trees ─────────

/** Half the width of the trunk from the ground to the top, and how high it is */
interface Trunk {
  high: number;
  half: readonly number[];
  /** Which way the top leans */
  lean: number;
  inside: 'door' | 'library' | 'shop' | 'passage' | 'none';
}

const TRUNKS: readonly (readonly (Trunk & { x: number })[])[] = [
  [{ x: 0, high: 3.5, half: [1.5, 1.2, 1.36, 1.5, 1.14, 0.8], lean: 0.1, inside: 'door' }],
  [{ x: 0, high: 3.4, half: [2.15, 1.86, 1.76, 1.66, 1.5, 1.2], lean: 0, inside: 'library' }],
  [{ x: 0.62, high: 3.5, half: [1.05, 0.9, 0.98, 0.96, 0.72, 0.52], lean: 0.5, inside: 'none' }, { x: -0.7, high: 3.0, half: [1.2, 1.0, 1.06, 1.0, 0.78, 0.56], lean: -0.44, inside: 'door' }],
  [{ x: 0, high: 4.3, half: [1.3, 1.0, 0.94, 0.9, 0.86, 0.72], lean: -0.06, inside: 'none' }],
  [{ x: 0, high: 3.2, half: [1.9, 1.72, 1.6, 1.4, 1.2, 0.98], lean: 0.1, inside: 'passage' }],
  [{ x: 0, high: 3.3, half: [1.4, 1.56, 1.86, 1.62, 1.0, 0.72], lean: 0, inside: 'shop' }],
];

const sampled = (list: readonly number[], t: number) => {
  const spot = clamp(t) * (list.length - 1);
  const i = Math.min(list.length - 2, Math.floor(spot));
  const f = spot - i;
  return mix(list[i], list[i + 1], f * f * (3 - 2 * f));
};

function drawTrunk(pen: Pen, things: Things, trunk: Trunk, paints: readonly (readonly string[])[], bandRolls: readonly number[], wear: Outfit) {
  const { look } = pen;
  const { bark } = things;
  const { high, half, lean, inside } = trunk;
  const middle = (t: number) => lean * t * t;
  const edge = (t: number, side: number): Dot => [middle(t) + side * sampled(half, t), -high * t];
  const steps = Array.from({ length: 9 }, (_, i) => i / 8);
  const foot = half[0];
  const outline = (c: Ctx) => {
    const left = steps.map((t) => edge(t, -1));
    const right = steps.map((t) => edge(t, 1)).reverse();
    traceSmooth(c, [...left, [middle(1), -high - 0.12], ...right, [foot * 1.22, 0.08], [foot * 0.8, 0.02], [foot * 0.42, 0.14], [0, 0.04], [-foot * 0.44, 0.15], [-foot * 0.8, 0.02], [-foot * 1.24, 0.1]]);
  };
  pen.form(bark, outline, 0.04);
  pen.clip(outline, () => {
    // Light from the left, folds in the bark
    pen.poly(light(look, bark, 0.16), [...steps.map((t): Dot => [edge(t, -1)[0] - 0.1, edge(t, -1)[1]]), ...steps.map((t): Dot => [middle(t) - sampled(half, t) * 0.45, -high * t]).reverse()], 0);
    pen.poly(deep(look, bark, 0.2), [...steps.map((t): Dot => [edge(t, 1)[0] + 0.1, edge(t, 1)[1]]), ...steps.map((t): Dot => [middle(t) + sampled(half, t) * 0.62, -high * t]).reverse()], 0);
    for (const [u, from, to] of [[-0.7, 0, 0.5], [-0.42, 0.3, 1], [-0.12, 0, 0.4], [0.16, 0.55, 1], [0.4, 0, 0.46], [0.74, 0.2, 0.9]]) pen.curve(deep(look, bark, 0.32), 0.035, [from, (from + to) / 2, to].map((t, i): Dot => [middle(t) + sampled(half, t) * (u + (i === 1 ? 0.05 : 0)), -high * t]));
    // Painted and carved bands go round the trunk
    const lowest = inside === 'library' || inside === 'passage' ? 0.66 : inside === 'shop' ? 0.62 : inside === 'door' ? 0.46 : 0.24;
    const count = inside === 'none' ? 4 : inside === 'door' ? 3 : 2;
    const room = (0.95 - lowest) / count;
    for (let i = 0; i < count; i++) {
      const t0 = lowest + room * i;
      const t1 = t0 + room * 0.78;
      const at: Place = (x, y) => {
        const t = mix(t1, t0, y);
        const turn = (x - 0.5) * Math.PI;
        return [middle(t) + sampled(half, t) * Math.sin(turn) * 1.01, -high * t + Math.cos(turn) * 0.2 - 0.1];
      };
      const colors = paints[wrap(i + Math.floor(bandRolls[0] * 7), paints.length)];
      const side = (y: number) => Array.from({ length: 11 }, (_, k): Dot => [k / 10, y]);
      patch(pen, colors[0], at, ...side(0), ...side(1).reverse());
      WEAVES[wrap(Math.floor(bandRolls[1] * 10) + i * 3, WEAVES.length)](pen, at, colors, Math.round(sampled(half, t0) * 5) + 2);
      for (const y of [0, 1]) pen.curve(things.white, 0.05, side(y).map(([x]) => at(x, y)));
    }
  });
  pen.ball(bark, middle(1), -high + 0.02, half[5] * 0.86, 0.24, 0, 0);
  const arch = (c: Ctx, w: number, h: number) => {
    c.moveTo(-w, 0.06);
    c.bezierCurveTo(-w * 1.1, -h * 0.6, -w * 0.72, -h, 0, -h);
    c.bezierCurveTo(w * 0.72, -h, w * 1.1, -h * 0.6, w, 0.06);
    c.closePath();
  };
  if (inside === 'door') pen.at(foot * 0.1, 0, 1, (home) => {
    home.form(deep(look, bark, 0.5), (c) => arch(c, 0.52, 1.36));
    home.form(things.red, (c) => arch(c, 0.42, 1.24));
    for (const x of [-0.18, 0.08]) home.line(deep(look, things.red, 0.36), 0.03, [x, 0], [x, -1.08]);
    home.ball(things.lamp, 0.02, -0.86, 0.14);
    home.disc(things.gold, 0.26, -0.52, 0.045);
  });
  else if (inside === 'passage') { // Short cut
    pen.form(deep(look, bark, 0.55), (c) => arch(c, 0.92, 1.92));
    pen.clip((c) => arch(c, 0.92, 1.92), () => {
      pen.form(things.path, (c) => {
        c.save();
        c.translate(0.2, 0);
        arch(c, 0.82, 1.78);
        c.restore();
      }, 0.02);
      pen.at(0.14, 0, 0.92, (p) => drawPerson(p, wear, POSES.walk, (h) => drawJar(h, things, things.clay, paints[1], 0.05, -1.04, 0.52)));
    });
  } else if (inside === 'shop') {
    pen.form(deep(look, bark, 0.6), (c) => c.roundRect(-1.0, -1.72, 1.9, 1.02, 0.3));
    pen.clip((c) => c.roundRect(-1.0, -1.72, 1.9, 1.02, 0.3), () => {
      pen.line(things.wood, 0.03, [0.42, -1.72], [0.42, -1.5]);
      pen.ball(things.lamp, 0.42, -1.42, 0.1, 0.12);
      pen.at(-0.24, -0.42, 1, (p) => drawPerson(p, wear, POSES.wave));
      for (const [x, color] of [[0.3, things.gold], [0.52, things.red], [0.74, things.green]] as const) {
        pen.box(color, x - 0.09, -1.0, 0.18, 0.3, 0.05);
        pen.line(things.white, 0.04, [x - 0.08, -0.84], [x + 0.08, -0.84]);
      }
    });
    pen.box(things.wood, -1.14, -0.76, 2.18, 0.14, 0.03);
    drawCloth(pen, 5, paints[0], -0.94, -0.62, 1.78, 0.34, 6);
  } else if (inside === 'library') { // Everything that was ever told under this tree
    pen.form(deep(look, bark, 0.66), (c) => arch(c, 1.26, 2.02));
    pen.clip((c) => arch(c, 1.26, 2.02), () => {
      pen.disc(withAlpha(things.lamp, 0.34), 0.1, -1.0, 1.1);
      const spines = [things.red, things.gold, things.blue, things.white, things.green, things.plum];
      for (let shelf = 0; shelf < 4; shelf++) {
        const y = -0.26 - shelf * 0.44;
        pen.flat(things.wood, -1.3, y, 2.6, 0.06);
        for (let i = 0; i < 17; i++) {
          if (wrap(i * 5 + shelf * 3, 11) === 0) continue;
          const tall = 0.24 + wrap(i * 7 + shelf * 5, 4) * 0.035;
          pen.box(spines[wrap(i * 5 + shelf * 7, 6)], -1.26 + i * 0.15, y - tall, 0.13, tall, 0.01, 0.012);
        }
      }
      for (const dx of [0.48, 0.78]) pen.line(things.wood, 0.05, [dx, 0], [dx - 0.1, -1.8]);
      for (let i = 1; i < 7; i++) pen.line(things.wood, 0.04, [0.48 - i * 0.014, -i * 0.26], [0.78 - i * 0.014, -i * 0.26]);
    });
    pen.box(things.wood, -0.62, -0.32, 0.5, 0.1, 0.03);
    for (const x of [-0.56, -0.18]) pen.line(things.wood, 0.06, [x, -0.26], [x, 0]);
    pen.at(-0.36, 0, 1, (p) => drawPerson(p, wear, { ...POSES.sit, hands: [[0.3, -0.54], [0.26, -0.5]], nod: 0.2 }, (h) => h.poly(things.white, [[0.16, -0.66], [0.32, -0.6], [0.5, -0.68], [0.5, -0.5], [0.32, -0.42], [0.16, -0.48]])));
  }
}

/** Short thick branches that look like roots, with something living at their ends */
function drawCrown(pen: Pen, things: Things, x: number, y: number, half: number, size: number, leafy: number, place: Rand, wild: number) {
  const { look } = pen;
  const { bark } = things;
  const count = 7;
  const tips: { at: Dot; turn: number }[] = [];
  const arms = Array.from({ length: count }, (_, i) => {
    const [bend, long, split] = rolls(place, 3);
    const a = -Math.PI * (0.06 + (i / (count - 1)) * 0.88) + (bend - 0.5) * 0.16;
    return { i, a, long: size * mix(0.82, 1.12, long) * (1.16 - Math.abs(Math.sin(a)) * 0.2), split, bend };
  });
  const joint = ({ a, long }: (typeof arms)[number], t: number, side = 0): Dot => {
    const reach = long * t;
    return [x + Math.cos(a) * (half * 0.6 + reach) + Math.cos(a + 1.57) * side, y + 0.1 + Math.sin(a) * reach * 0.86 - t * t * 0.16 + Math.sin(a + 1.57) * side * 0.8];
  };
  for (const arm of [...arms].sort((p, q) => Math.abs(q.i - 3) - Math.abs(p.i - 3))) {
    const from: Dot = [x + Math.cos(arm.a) * half * 0.55, y + 0.24];
    const fork = joint(arm, 0.56);
    const thick = 0.24 * (half > 0.8 ? 1 : 0.8);
    const twigs = [-0.5, 0.06, 0.52].map((side) => joint(arm, side === 0.06 ? 1.04 : 0.9, side * (0.8 + arm.split * 0.5)));
    for (const tip of twigs) {
      const knee: Dot = [mix(fork[0], tip[0], 0.55), mix(fork[1], tip[1], 0.55) + 0.05];
      pen.limb(bark, [fork, knee, tip], [thick * 0.5, thick * 0.3, thick * 0.1]);
      for (const side of [-1, 1]) {
        const end: Dot = [tip[0] + Math.cos(arm.a + side * 0.9) * 0.26, tip[1] + Math.sin(arm.a + side * 0.9) * 0.22];
        pen.limb(bark, [knee, [mix(knee[0], end[0], 0.6), mix(knee[1], end[1], 0.6)], end], [thick * 0.2, thick * 0.12, thick * 0.05]);
        tips.push({ at: end, turn: arm.a });
      }
      tips.push({ at: tip, turn: arm.a });
    }
    pen.limb(bark, [from, joint(arm, 0.28), fork], [thick * 1.25, thick * 0.92, thick * 0.56]);
  }
  pen.ball(bark, x, y + 0.2, half * 0.9, 0.3, 0, 0);
  // Tufts of leaves, only as many as the season allows
  tips.forEach(({ at: [tx, ty] }, i) => {
    const [there, r, tone] = rolls(place, 3);
    if (there > leafy * 1.1) return;
    const color = tone < 0.5 ? things.leaf : light(look, things.leaf, 0.16);
    const s = mix(0.17, 0.3, r) * mix(0.8, 1.15, leafy);
    pen.form(color, (c) => {
      for (const [dx, dy] of [[-0.9, 0.1], [0.9, 0.1], [0, -0.5]]) {
        c.moveTo(tx + dx * s + s * 0.86, ty + dy * s);
        c.ellipse(tx + dx * s, ty + dy * s, s * 0.86, s * 0.68, 0, 0, TAU);
      }
    }, 0.022);
    if (i % 4 === 0) pen.disc(light(look, color, 0.4), tx - s * 0.2, ty - s * 0.5, s * 0.34, s * 0.2);
  });
  // Fruit on strings, bats, nests and birds
  arms.forEach((arm, i) => {
    const [ax, ay] = joint(arm, 0.74);
    const what = Math.floor(wrap(wild * 7 + i * 3, 7));
    if (what < 2) {
      pen.line(things.wood, 0.028, [ax, ay], [ax, ay + 0.34]);
      pen.ball(things.gold, ax, ay + 0.5, 0.11, 0.18);
    } else if (what === 2 || what === 5) pen.at(ax, ay + 0.04, 0.82, (bat) => { // Asleep until the music stops
      bat.line(things.coal, 0.04, [-0.05, 0], [-0.05, 0.12]);
      bat.line(things.coal, 0.04, [0.05, 0], [0.05, 0.12]);
      bat.blob(things.coal, [[-0.13, 0.12], [0.13, 0.12], [0.2, 0.36], [0.08, 0.62], [-0.08, 0.62], [-0.2, 0.36]]);
      bat.ball(things.plum, 0, 0.66, 0.12, 0.11);
      for (const side of [-1, 1]) bat.facet(things.plum, [side * 0.03, 0.74], [side * 0.15, 0.7], [side * 0.13, 0.9]);
      bat.line(things.coal, 0.02, [-0.07, 0.66], [-0.03, 0.66]);
      bat.line(things.coal, 0.02, [0.03, 0.66], [0.07, 0.66]);
    });
    else if (what === 3) { // A weaver bird's nest
      pen.line(things.wood, 0.03, [ax, ay], [ax, ay + 0.24]);
      pen.blob(things.gold, [[ax - 0.05, ay + 0.2], [ax + 0.05, ay + 0.2], [ax + 0.22, ay + 0.5], [ax + 0.1, ay + 0.76], [ax - 0.12, ay + 0.74], [ax - 0.22, ay + 0.5]]);
      pen.ball(things.coal, ax + 0.06, ay + 0.56, 0.08, 0.09, 0, 0);
      pen.curve(deep(look, things.gold, 0.36), 0.022, [[ax - 0.16, ay + 0.42], [ax, ay + 0.36], [ax + 0.16, ay + 0.42]]);
    } else if (i > 0 && i < 6) pen.at(ax, ay - 0.16, 0.62, (bird) => { // A hornbill
      bird.limb(things.coal, [[-0.34, 0.1], [-0.72, 0.3]], [0.07, 0.05]);
      bird.blob(things.coal, [[-0.4, 0.02], [-0.16, -0.3], [0.14, -0.4], [0.24, -0.1], [0, 0.14], [-0.26, 0.16]]);
      bird.disc(things.white, 0.08, -0.08, 0.13, 0.16);
      bird.ball(things.coal, 0.2, -0.46, 0.17, 0.16);
      bird.limb(things.gold, [[0.3, -0.48], [0.56, -0.44], [0.7, -0.26]], [0.09, 0.075, 0.02]);
      bird.limb(things.red, [[0.22, -0.6], [0.46, -0.6]], [0.06, 0.035]);
      bird.disc(things.white, 0.24, -0.48, 0.04);
      bird.disc(things.coal, 0.25, -0.48, 0.02);
    }, 0, arm.a < -1.57);
  });
}

// ── People and goods ─────────

const POSES = {
  stand: { hip: [0, -0.45], neck: [0.01, -0.78], hands: [[0.14, -0.44], [-0.1, -0.42]], feet: [[-0.09, 0], [0.09, 0]] },
  walk: { hip: [0, -0.45], neck: [0.02, -0.78], hands: [[0.2, -0.48], [-0.14, -0.46]], feet: [[-0.17, -0.02], [0.16, 0]] },
  wave: { hip: [0, -0.45], neck: [0, -0.78], hands: [[0.14, -0.44], [0.26, -1.04]], feet: [[-0.09, 0], [0.09, 0]], nod: -0.1 },
  carry: { hip: [0, -0.45], neck: [0.01, -0.78], hands: [[0.24, -0.6], [0.28, -0.56]], feet: [[-0.1, 0], [0.1, 0]] },
  sit: { hip: [0, -0.34], neck: [0.02, -0.68], hands: [[0.28, -0.46], [0.22, -0.42]], feet: [[0.28, 0], [0.18, 0.02]] },
  floor: { hip: [0, -0.1], neck: [0.02, -0.44], hands: [[0.26, -0.3], [0.2, -0.24]], feet: [[0.3, 0], [0.34, 0.02]] },
  dance: { hip: [0.04, -0.46], neck: [-0.04, -0.78], hands: [[-0.36, -0.98], [0.32, -1.02]], feet: [[-0.22, 0], [0.26, -0.2]], mood: 'sing' },
} as const satisfies Record<string, Pose>;

function drawJar(pen: Pen, things: Things, clay: string, colors: readonly string[], x: number, y: number, size: number, weave = 1) {
  pen.at(x, y, size, (jar) => {
    const body = (c: Ctx) => {
      c.moveTo(-0.16, -1.0);
      c.lineTo(0.16, -1.0);
      c.bezierCurveTo(0.1, -0.8, 0.5, -0.72, 0.46, -0.4);
      c.bezierCurveTo(0.42, -0.1, 0.2, 0, 0, 0);
      c.bezierCurveTo(-0.2, 0, -0.42, -0.1, -0.46, -0.4);
      c.bezierCurveTo(-0.5, -0.72, -0.1, -0.8, -0.16, -1.0);
      c.closePath();
    };
    jar.form(clay, body, 0.05);
    jar.clip(body, () => WEAVES[wrap(weave, WEAVES.length)](jar, (px, py) => [-0.5 + px, -0.62 + py * 0.32], [clay, things.white, colors[1], things.gold], 5));
    jar.box(clay, -0.21, -1.06, 0.42, 0.1, 0.04, 0.04);
  });
}

function drawBasket(pen: Pen, colors: readonly string[], x: number, y: number, size: number, weave: number, lid = false) {
  pen.at(x, y, size, (basket) => {
    const body: Dot[] = [[-0.5, -0.62], [0.5, -0.62], [0.36, 0], [-0.36, 0]];
    basket.poly(colors[0], body, 0.05);
    basket.clip((c) => body.forEach((point) => c.lineTo(...point)), () => WEAVES[wrap(weave, WEAVES.length)](basket, (px, py) => [-0.52 + px * 1.04, -0.54 + py * 0.44], colors, 5));
    if (lid) basket.poly(colors[1], [[-0.56, -0.6], [0.56, -0.6], [0.1, -0.96], [-0.1, -0.96]], 0.05);
    else basket.box(colors[1], -0.55, -0.7, 1.1, 0.12, 0.05, 0.05);
  });
}

function drawDrum(pen: Pen, things: Things, color: string, colors: readonly string[], x: number, y: number, size: number) {
  pen.at(x, y, size, (drum) => {
    drum.poly(color, [[-0.32, -0.9], [0.32, -0.9], [0.13, -0.36], [0.24, 0], [-0.24, 0], [-0.13, -0.36]], 0.04);
    for (let i = 0; i < 5; i++) drum.line(things.white, 0.035, [-0.3 + i * 0.15, -0.82 + (i % 2) * 0.24], [-0.15 + i * 0.15 > 0.3 ? 0.3 : -0.15 + i * 0.15, -0.58 - (i % 2) * 0.24]);
    drum.box(colors[1], -0.22, -0.16, 0.44, 0.08, 0.02, 0.02);
    drum.ball(things.white, 0, -0.92, 0.34, 0.11);
  });
}

type Goods = (pen: Pen, things: Things, paints: readonly (readonly string[])[], wears: readonly Outfit[], roll: number) => void;

/** Two poles, a roof of cloth and a table */
function booth(pen: Pen, things: Things, colors: readonly string[], weave: number, wear: Outfit, pose: Pose, goods?: (table: Pen) => void, held?: (pen: Pen) => void, spot = -0.1) {
  const { look } = pen;
  pen.disc(withAlpha(look.ink, 0.2), 0, 0.02, 1.36, 0.2);
  for (const x of [-1.0, 1.0]) pen.line(things.wood, 0.07, [x, -0.05], [x, -1.9]);
  pen.at(spot, -0.06, 1, (p) => drawPerson(p, wear, pose, held));
  if (goods) {
    for (const x of [-0.84, 0.84]) pen.line(things.wood, 0.07, [x, -0.4], [x, 0.08]);
    drawCloth(pen, weave + 3, colors, -0.98, -0.44, 1.96, 0.34, 7);
    pen.box(things.wood, -1.06, -0.52, 2.12, 0.1, 0.03);
    pen.at(0, -0.52, 1, goods);
  }
  for (const x of [-1.12, 1.12]) pen.line(things.wood, 0.07, [x, 0.1], [x, -1.62]);
  // The roof slopes to the front
  const at: Place = (x, y) => [mix(-1.1, 1.1, x) * mix(0.94, 1.18, y), mix(-2.12, -1.58, y)];
  pen.poly(colors[0], [at(0, 0), at(1, 0), at(1, 1), at(0, 1)]);
  WEAVES[wrap(weave, WEAVES.length)](pen, (x, y) => at(x, 0.08 + y * 0.84), colors, 7);
  for (let i = 0; i < 8; i++) {
    const [[l, y], [r]] = [at(i / 8, 1), at((i + 1) / 8, 1)];
    pen.form(i % 2 ? colors[1] : colors[0], (c) => {
      c.moveTo(l, y);
      c.lineTo(r, y);
      c.quadraticCurveTo(r, y + 0.2, (l + r) / 2, y + 0.2);
      c.quadraticCurveTo(l, y + 0.2, l, y);
    }, 0.018);
  }
}

const buyer = (pen: Pen, things: Things, wear: Outfit, x: number, roll: number) => pen.at(x, 0.14, 1, (p) => drawPerson(p, wear, roll < 0.5 ? POSES.carry : POSES.wave, roll < 0.5 ? (h) => drawBasket(h, [things.gold, things.red, things.white], 0.32, -0.42, 0.36, 6) : undefined), 0, true);

const heap = (pen: Pen, color: string, x: number, rows: number, r: number, draw?: (x: number, y: number) => void) => {
  for (let j = 0; j < rows; j++) for (let i = 0; i < rows - j; i++) {
    const [px, py] = [x + (i - (rows - j - 1) / 2) * r * 2, -r * 0.9 - j * r * 1.6];
    pen.ball(color, px, py, r, r * 0.92);
    draw?.(px, py);
  }
};

/** Stalls beside the trunks. About 2.8 wide. */
const STALLS: readonly Goods[] = [
  (pen, things, paints, [one, two], roll) => { // Baskets in baskets in baskets
    booth(pen, things, paints[0], 0, one, POSES.wave, (table) => {
      drawBasket(table, paints[1], -0.72, 0, 0.5, 1, true);
      drawBasket(table, paints[2], -0.2, 0, 0.44, 3);
      drawBasket(table, paints[0], 0.3, 0, 0.5, 0, true);
      drawBasket(table, paints[3], 0.78, 0, 0.42, 4);
    });
    drawBasket(pen, paints[2], -1.36, 0.2, 0.7, 9);
    buyer(pen, things, two, 1.62, roll);
  },
  (pen, things, paints, [one, two]) => { // The drum maker tests every one of them
    booth(pen, things, paints[1], 7, one, { ...POSES.stand, hands: [[0.14, -0.6], [0.36, -0.86]], mood: 'sing' });
    for (const [x, s, k] of [[-0.8, 0.8, 0], [-0.3, 0.92, 1], [0.34, 0.74, 2], [0.84, 0.86, 3]]) drawDrum(pen, things, [things.red, things.wood, things.green, things.clay][k], paints[k], x, 0.14, s);
    pen.at(1.62, 0.12, 0.9, (p) => drawPerson(p, two, POSES.dance));
  },
  (pen, things, paints, [one, two], roll) => { // Cloth by the arm
    pen.disc(withAlpha(pen.look.ink, 0.2), 0, 0.02, 1.5, 0.2);
    for (const x of [-1.4, 1.4]) pen.line(things.wood, 0.08, [x, 0.06], [x, -2.1]);
    for (const [y, count, shift] of [[-2.04, 3, 0], [-1.18, 3, 4]]) {
      pen.line(things.wood, 0.05, [-1.44, y], [1.44, y]);
      for (let i = 0; i < count; i++) drawCloth(pen, Math.floor(roll * 10) + shift + i, paints[wrap(i + shift, paints.length)], -1.3 + i * 0.88, y, 0.8, shift ? 0.98 : 0.76, 3, (i - 1) * 0.03, 2);
    }
    pen.at(-1.0, 0.2, 1, (p) => drawPerson(p, one, POSES.carry, (h) => drawCloth(h, 3, paints[1], 0.12, -0.62, 0.42, 0.34, 3)));
    pen.at(1.3, 0.2, 1, (p) => drawPerson(p, two, { ...POSES.stand, hands: [[0.3, -0.8], [0.12, -0.96]], mood: 'wow' }), 0, true);
  },
  (pen, things, paints, [one, two], roll) => { // Melons
    booth(pen, things, paints[2], 6, one, POSES.carry, (table) => {
      heap(table, things.green, -0.52, 3, 0.17, (x, y) => table.curve(light(table.look, things.green, 0.45), 0.03, [[x - 0.05, y - 0.13], [x, y], [x - 0.05, y + 0.13]]));
      for (const x of [0.24, 0.72]) {
        table.form(things.green, (c) => {
          c.arc(x, -0.24, 0.23, 0, Math.PI);
          c.closePath();
        });
        table.form(things.red, (c) => {
          c.arc(x, -0.24, 0.17, 0, Math.PI);
          c.closePath();
        }, 0);
        for (const dx of [-0.08, 0, 0.08]) table.disc(things.coal, x + dx, -0.18, 0.018, 0.028);
      }
    });
    heap(pen, things.green, -1.42, 2, 0.2);
    buyer(pen, things, two, 1.6, roll);
  },
  (pen, things, paints, [one, two]) => { // The barber, mirror included
    booth(pen, things, paints[3], 4, two, { ...POSES.stand, hands: [[0.24, -0.84], [0.36, -0.94]] }, undefined, (h) => {
      for (const dy of [-0.04, 0.05]) h.line(things.coal, 0.025, [0.36, -0.94], [0.52, -0.94 + dy]);
    });
    pen.box(things.wood, 0.24, -0.3, 0.46, 0.1, 0.03);
    for (const x of [0.3, 0.64]) pen.line(things.wood, 0.06, [x, -0.24], [x, 0.1]);
    pen.at(0.46, 0.1, 0.96, (p) => {
      drawPerson(p, one, POSES.sit);
      p.poly(things.white, [[-0.14, -0.7], [0.16, -0.7], [0.32, -0.32], [-0.24, -0.32]]);
    });
    pen.box(things.gold, -0.86, -1.32, 0.42, 0.56, 0.2);
    pen.flat(light(pen.look, things.blue, 0.6), -0.8, -1.26, 0.3, 0.44, 0.15);
    pen.at(-1.44, 0.16, 0.62, (dog) => drawDog(dog, things.white, things.wood, things.red, true));
  },
  (pen, things, paints, [one, two], roll) => { // Pots
    booth(pen, things, paints[0], 8, one, POSES.wave, (table) => {
      for (const [i, x] of [-0.74, -0.26, 0.24, 0.72].entries()) drawJar(table, things, i % 2 ? things.clay : things.plum, paints[i], x, 0.02, 0.5, i * 3 + 1);
    });
    drawJar(pen, things, things.clay, paints[1], -1.4, 0.24, 0.86, 0);
    drawJar(pen, things, things.plum, paints[2], 1.36, 0.24, 0.62, 5);
    buyer(pen, things, two, 1.94, roll);
  },
  (pen, things, paints, [one, two], roll) => { // Spices
    booth(pen, things, paints[1], 3, one, POSES.carry, (table) => {
      for (const [i, color] of [things.gold, things.red, things.green, things.wood, things.plum].entries()) {
        const x = -0.8 + i * 0.4;
        table.poly(color, [[x - 0.15, -0.16], [x + 0.15, -0.16], [x, -0.46]]);
        table.form(things.white, (c) => {
          c.arc(x, -0.16, 0.18, 0, Math.PI);
          c.closePath();
        });
      }
    }, (h) => h.line(things.wood, 0.05, [0.28, -0.56], [0.44, -0.66]));
    buyer(pen, things, two, 1.56, roll);
  },
  (pen, things, paints, [one, two], roll) => { // Bananas and mangos, and a customer with four hands
    booth(pen, things, paints[2], 9, one, POSES.wave, (table) => {
      heap(table, things.red, 0.56, 3, 0.13);
      for (const x of [-0.7, -0.2]) for (const a of [-0.5, -0.16, 0.18, 0.5]) table.at(x, -0.3, 1, (hand) => hand.limb(things.gold, [[0, 0], [0.05, 0.16], [0, 0.28]], [0.03, 0.055, 0.02]), a);
    });
    pen.at(0.76, -2.0, 0.8, (ape) => drawMonkey(ape, things, roll < 0.5));
    buyer(pen, things, two, 1.6, 0.7);
  },
  (pen, things, paints, [one, two]) => { // The tailor
    booth(pen, things, paints[3], 2, one, { ...POSES.sit, hip: [0, -0.4], neck: [0.06, -0.74] }, (table) => {
      table.blob(things.coal, [[-0.1, -0.02], [0.02, -0.12], [0.06, -0.34], [0.5, -0.4], [0.62, -0.3], [0.62, -0.06], [0.5, -0.04], [0.48, -0.22], [0.22, -0.2], [0.2, -0.02]]);
      table.ball(things.gold, 0.68, -0.26, 0.11);
      drawCloth(table, 0, paints[1], -0.86, -0.1, 0.8, 0.34, 4);
    });
    pen.line(things.wood, 0.06, [-1.44, 0.14], [-1.44, -1.24]);
    const gown: Dot[] = [[-1.6, -1.14], [-1.28, -1.14], [-1.14, -0.84], [-1.26, -0.8], [-1.12, -0.12], [-1.76, -0.12], [-1.62, -0.8], [-1.74, -0.84]];
    pen.poly(paints[2][0], gown);
    pen.clip((c) => gown.forEach((point) => c.lineTo(...point)), () => WEAVES[7](pen, (x, y) => [-1.78 + x * 0.68, -0.76 + y * 0.6], paints[2], 3));
    pen.at(1.6, 0.14, 0.98, (p) => drawPerson(p, two, POSES.wave), 0, true);
  },
  (pen, things, paints, [one, two]) => { // Tea is poured from as high as possible
    booth(pen, things, paints[0], 5, one, { ...POSES.stand, hands: [[0.36, -0.62], [0.3, -1.08]] }, (table) => {
      for (const x of [-0.8, -0.54, 0.7]) table.box(things.gold, x - 0.07, -0.18, 0.14, 0.18, 0.02);
      table.ball(things.white, -0.66, -0.02, 0.32, 0.06);
    }, (h) => {
      h.ball(things.blue, 0.34, -1.16, 0.15, 0.13);
      h.line(things.blue, 0.045, [0.44, -1.12], [0.56, -1.2]);
      h.curve(things.gold, 0.03, [[0.56, -1.2], [0.6, -0.96], [0.56, -0.66]]);
      h.box(things.white, 0.48, -0.66, 0.14, 0.16, 0.02);
    });
    pen.box(things.wood, 1.4, -0.28, 0.42, 0.1, 0.03);
    for (const x of [1.46, 1.76]) pen.line(things.wood, 0.05, [x, -0.2], [x, 0.14]);
    pen.at(1.62, 0.14, 0.96, (p) => drawPerson(p, two, POSES.sit, (h) => h.box(things.white, 0.22, -0.56, 0.12, 0.13, 0.02)), 0, true);
  },
  (pen, things, paints, [one, two]) => { // Everything on two wheels
    booth(pen, things, paints[1], 6, two, POSES.wave, undefined, undefined, -0.62);
    pen.at(0.34, 0.16, 1.02, (bike) => {
      for (const x of [-0.5, 0.5]) {
        bike.stroke(things.coal, 0.07, (c) => c.arc(x, -0.86, 0.3, 0, TAU));
        for (let i = 0; i < 4; i++) bike.line(things.white, 0.02, [x - Math.cos(i * 0.785) * 0.26, -0.86 - Math.sin(i * 0.785) * 0.26], [x + Math.cos(i * 0.785) * 0.26, -0.86 + Math.sin(i * 0.785) * 0.26]);
      }
      bike.line(things.red, 0.07, [-0.5, -0.86], [-0.1, -0.4], [0.32, -0.38], [0, -0.86], [-0.5, -0.86]);
      bike.line(things.red, 0.07, [0.5, -0.86], [0.34, -0.2], [0.2, -0.04]);
      bike.line(things.red, 0.07, [0, -0.86], [-0.16, -0.04]);
      bike.ball(things.gold, 0, -0.86, 0.09);
      bike.line(things.coal, 0.05, [-0.06, -0.98], [0.06, -0.74]);
      bike.box(things.coal, -0.32, -0.08, 0.32, 0.08, 0.03);
    });
    pen.at(-1.0, 0.24, 0.98, (p) => drawPerson(p, one, { ...POSES.sit, hip: [0, -0.24], neck: [0.12, -0.56], hands: [[0.44, -0.7], [0.5, -0.56]] }, (h) => h.line(things.gold, 0.05, [0.5, -0.56], [0.7, -0.62])));
  },
  (pen, things, paints, [one, two], roll) => { // Hats for every head
    booth(pen, things, paints[2], 1, one, POSES.wave, (table) => {
      for (const [i, x] of [-0.68, 0, 0.68].entries()) for (let j = 0; j < 3; j++) {
        const color = [things.gold, things.red, things.white][(i + j) % 3];
        table.ball(color, x, -0.05 - j * 0.15, 0.31, 0.08);
        table.form(color, (c) => {
          c.arc(x, -0.07 - j * 0.15, 0.17, Math.PI, TAU);
          c.closePath();
        });
      }
    });
    buyer(pen, things, { ...two, cap: 'straw' }, 1.6, roll);
  },
];

/** What happens in the open. About 3.8 wide. */
const SHOWS: readonly Goods[] = [
  (pen, things, paints, wears) => { // School. Today: the giraffe.
    drawCloth(pen, 4, paints[1], -1.0, -0.14, 2.9, 0.5, 9, -0.24);
    pen.line(things.wood, 0.06, [-1.9, 0.1], [-1.66, -1.5]);
    pen.line(things.wood, 0.06, [-0.86, 0.1], [-1.1, -1.5]);
    pen.box(things.wood, -1.94, -1.5, 1.12, 0.9, 0.03);
    pen.flat(deep(pen.look, things.green, 0.6), -1.87, -1.43, 0.98, 0.76);
    pen.line(things.white, 0.045, [-1.62, -0.76], [-1.6, -0.96], [-1.32, -1.0], [-1.18, -1.32], [-1.04, -1.28]);
    pen.line(things.white, 0.045, [-1.32, -0.76], [-1.3, -0.98]);
    pen.at(-0.52, 0.02, 1.08, (p) => drawPerson(p, { ...wears[0], cap: 'scarf' }, { ...POSES.stand, hands: [[0.14, -0.44], [0.4, -0.9]] }, (h) => h.line(things.wood, 0.035, [0.4, -0.9], [0.62, -1.1])), 0, true);
    [[0.3, 0.02], [0.9, -0.02], [1.5, 0.02], [0.56, 0.3], [1.2, 0.3]].forEach(([x, y], i) => pen.at(x, y, 0.74, (p) => drawPerson(p, wears[1 + (i % 4)], i === 1 ? { ...POSES.floor, hands: [[0.24, -0.26], [0.2, -0.86]] } : POSES.floor), 0, true));
  },
  (pen, things, paints, wears) => { // A very long story
    drawCloth(pen, 7, paints[2], -0.62, -0.06, 1.3, 0.34, 4, -0.16);
    pen.at(-0.1, 0.12, 1.1, (p) => drawPerson(p, { ...wears[0], dress: 'robe' }, { ...POSES.floor, hands: [[0.34, -0.72], [-0.3, -0.7]], mood: 'wow' }));
    for (const [i, [x, y, mirror]] of [[-1.6, 0.04, 0], [-1.24, 0.42, 0], [1.1, 0.42, 1], [1.56, 0.04, 1]].entries()) pen.at(x, y, 0.78, (p) => drawPerson(p, wears[1 + (i % 4)], POSES.floor), 0, mirror === 1);
    pen.at(0.7, 0.2, 0.5, (cat) => drawCat(cat, things.gold, things.coal, 'sit'));
  },
  (pen, things, _, wears) => { // Balafon and dancers
    for (const x of [-1.5, -0.34]) pen.line(things.wood, 0.06, [x, -0.44], [x, 0.08]);
    for (let i = 0; i < 9; i++) {
      pen.ball(things.gold, -1.54 + i * 0.155, -0.28, 0.075, 0.1, 0, 0.014);
      pen.box(i % 2 ? things.red : things.wood, -1.6 + i * 0.155, -0.6 + i * 0.012, 0.12, 0.26 - i * 0.02, 0.02, 0.014);
    }
    pen.at(-1.0, -0.1, 1, (p) => drawPerson(p, wears[0], { ...POSES.stand, hands: [[0.3, -0.72], [-0.16, -0.74]], mood: 'sing' }, (h) => {
      for (const [x, tx] of [[0.3, 0.4], [-0.16, -0.24]]) {
        h.line(things.wood, 0.03, [x, -0.72], [tx, -0.54]);
        h.ball(things.white, tx, -0.52, 0.045);
      }
    }));
    pen.box(things.wood, -1.62, -0.44, 1.42, 0.07, 0.02);
    for (const [i, x] of [0.36, 1.06, 1.74].entries()) pen.at(x, 0.16 - (i % 2) * 0.12, 0.98, (p) => drawPerson(p, wears[1 + i], POSES.dance), 0, i % 2 === 1);
  },
  (pen, things, paints, wears) => { // One more game
    drawCloth(pen, 5, paints[0], -1.1, -0.02, 2.3, 0.34, 7, -0.12);
    pen.at(-0.12, -0.12, 0.98, (p) => drawPerson(p, wears[2], { ...POSES.stand, hands: [[0.14, -0.44], [0.12, -0.64]] }));
    pen.box(things.wood, -0.5, -0.24, 1.0, 0.2, 0.08);
    for (let i = 0; i < 5; i++) {
      pen.disc(deep(pen.look, things.wood, 0.5), -0.36 + i * 0.18, -0.17, 0.07, 0.04);
      pen.disc(i % 2 ? things.white : things.gold, -0.36 + i * 0.18, -0.18, 0.035, 0.028);
    }
    pen.at(-0.94, 0.12, 0.98, (p) => drawPerson(p, wears[0], { ...POSES.floor, hands: [[0.44, -0.28], [0.14, -0.6]] }));
    pen.at(0.94, 0.12, 0.98, (p) => drawPerson(p, wears[1], { ...POSES.floor, hands: [[0.3, -0.3], [0.16, -0.86]], mood: 'wow' }), 0, true);
    pen.at(1.74, 0.0, 0.98, (p) => drawPerson(p, wears[3], POSES.wave), 0, true);
  },
  (pen, things, _, wears, roll) => { // A goat is worth six baskets, or five
    pen.at(-0.9, 0, 1, (goat) => drawGoat(goat, things.white, things.wood, things.coal));
    pen.at(-1.7, 0.2, 0.8, (goat) => drawGoat(goat, things.coal, things.white, things.gold));
    pen.at(-0.4, 0.36, 0.66, (goat) => drawGoat(goat, things.gold, things.coal, things.white));
    pen.at(0.5, 0.04, 1.02, (p) => drawPerson(p, { ...wears[0], cap: 'straw' }, roll < 0.5 ? POSES.wave : { ...POSES.stand, hands: [[0.34, -0.7], [0.1, -0.5]] }));
    pen.at(1.36, 0.04, 1.02, (p) => drawPerson(p, wears[1], { ...POSES.stand, hands: [[0.34, -0.72], [-0.1, -0.5]], mood: 'grim' }), 0, true);
  },
  (pen, things, paints, wears) => { // Water comes on foot
    for (const [i, x] of [-1.5, -0.5, 0.5].entries()) pen.at(x, 0.1, 1.02, (p) => drawPerson(p, { ...wears[i], cap: 'scarf', dress: 'robe' }, { ...POSES.walk, hands: [[0.16, -0.46], [0.24, -1.1]] }, (h) => drawJar(h, things, i % 2 ? things.plum : things.clay, paints[i], 0.03, -1.05, 0.56, i * 4 + 1)));
    pen.at(1.46, 0.1, 0.68, (p) => drawPerson(p, wears[3], POSES.walk, (h) => drawJar(h, things, things.clay, paints[1], 0.03, -1.05, 0.5, 3)));
  },
  (pen, things, paints, wears) => { // The tallest customer has a basket as well
    pen.at(0.3, 0.1, 0.98, (tall) => drawGiraffe(tall, things, paints[1]));
    pen.at(-1.1, 0.14, 1, (p) => drawPerson(p, wears[0], { ...POSES.wave, nod: -0.5, mood: 'wow' }, (h) => h.ball(things.red, 0.28, -1.12, 0.09)));
  },
  (pen, things, _, wears) => { // Hoops
    for (const [i, x] of [-1.3, 0.1, 1.4].entries()) {
      pen.stroke([things.red, things.gold, things.blue][i], 0.07, (c) => c.arc(x + 0.52, -0.26, 0.32, 0, TAU));
      pen.at(x, 0.08, 0.8, (p) => drawPerson(p, wears[i], { ...POSES.walk, hands: [[0.32, -0.6], [-0.2, -0.56]], feet: [[-0.32, -0.16], [0.26, 0]], mood: 'sing' }, (h) => h.line(things.wood, 0.035, [0.32, -0.6], [0.5, -0.4])));
    }
  },
  (pen, things, paints, wears) => { // Free showers
    pen.disc(things.blue, 0.2, 0.12, 1.7, 0.2);
    pen.at(-0.5, 0.06, 1.5, (animal) => drawElephant(animal, toned(pen.look, lerpColor(things.coal, things.white, 0.5), pen.look.night ? 0.5 : 0.5), paints[0][0], paints[0][1], [[0.62, -0.72], [0.86, -0.6], [0.92, -0.86], [0.86, -1.04]]), 0, false, 0.018);
    for (const [dx, dy] of [[0.2, 0], [0.5, 0.1], [0.36, -0.2], [0.72, 0.36], [0.6, -0.1], [0.86, 0.1]]) pen.ball(light(pen.look, things.blue, 0.5), 0.8 + dx, -1.6 + dy, 0.07, 0.09, 0, 0.012);
    for (const [i, x] of [1.2, 1.76].entries()) pen.at(x, 0.12, 0.74, (p) => drawPerson(p, wears[i], POSES.dance), 0, i === 1);
  },
];

function drawMonkey(pen: Pen, things: Things, eats: boolean) {
  const fur = things.wood;
  pen.curve(fur, 0.07, [[-0.24, -0.1], [-0.56, 0], [-0.6, 0.4], [-0.42, 0.44]]);
  pen.limb(fur, [[-0.06, -0.2], [0.24, -0.26], [0.2, 0]], [0.1, 0.08, 0.06]);
  pen.blob(fur, [[-0.26, 0], [-0.24, -0.36], [0, -0.56], [0.18, -0.34], [0.14, 0]]);
  pen.limb(fur, [[0.04, -0.42], [0.28, -0.36], [0.36, -0.54]], [0.06, 0.05, 0.05]);
  if (eats) pen.limb(things.gold, [[0.34, -0.5], [0.42, -0.62], [0.38, -0.76]], [0.03, 0.055, 0.02]);
  for (const x of [-0.12, 0.26]) pen.ball(fur, x, -0.7, 0.09);
  pen.ball(fur, 0.06, -0.7, 0.21, 0.2);
  pen.disc(light(pen.look, fur, 0.55), 0.09, -0.66, 0.14, 0.13);
  for (const x of [0.03, 0.15]) pen.disc(things.coal, x, -0.7, 0.025, 0.03);
  pen.curve(things.coal, 0.022, [[0.03, -0.6], [0.09, -0.58], [0.16, -0.61]]);
}

function drawGiraffe(pen: Pen, things: Things, colors: readonly string[]) {
  const [hide, spots] = [light(pen.look, things.gold, 0.2), things.wood];
  pen.limb(hide, [[-0.74, -1.3], [-0.94, -1.1], [-0.9, -0.8]], [0.03, 0.03, 0.02]);
  for (const [x, foot, far] of [[-0.5, -0.56, 1], [0.32, 0.36, 1], [-0.62, -0.7, 0], [0.42, 0.52, 0]]) {
    pen.limb(far ? deep(pen.look, hide, 0.2) : hide, [[x, -1.1], [foot, -0.06]], [0.12, 0.065]);
    pen.box(things.coal, foot - 0.08, -0.1, 0.16, 0.1, 0.02);
  }
  pen.blob(hide, [[-0.76, -1.3], [-0.4, -1.5], [0.3, -1.6], [0.56, -1.4], [0.46, -1.0], [-0.1, -0.92], [-0.68, -0.98]]);
  pen.limb(hide, [[0.36, -1.36], [0.66, -2.2], [0.82, -2.9]], [0.22, 0.15, 0.11]);
  for (const [x, y, r] of [[-0.5, -1.22, 0.12], [-0.2, -1.34, 0.13], [-0.24, -1.08, 0.1], [0.08, -1.18, 0.13], [0.26, -1.42, 0.12], [0.44, -1.66, 0.1], [0.54, -1.94, 0.09], [0.66, -2.24, 0.08], [0.72, -2.54, 0.07], [0.36, -1.12, 0.08]]) pen.poly(spots, Array.from({ length: 5 }, (_, i): Dot => [x + Math.cos(i * 1.257 + x * 5) * r, y + Math.sin(i * 1.257 + x * 5) * r]), 0);
  for (const x of [0.76, 0.9]) {
    pen.line(hide, 0.05, [x, -3.0], [x - 0.02, -3.24]);
    pen.ball(spots, x - 0.02, -3.26, 0.05);
  }
  pen.poly(hide, [[0.7, -3.0], [0.44, -3.12], [0.66, -2.88]]);
  pen.limb(hide, [[0.8, -2.94], [1.2, -2.76]], [0.16, 0.1]);
  pen.disc(things.coal, 0.92, -2.98, 0.032, 0.042);
  pen.curve(things.coal, 0.024, [[1.1, -2.72], [1.2, -2.7], [1.27, -2.74]]);
  // The basket hangs from its neck
  pen.line(things.red, 0.05, [0.42, -1.86], [0.74, -1.02], [0.82, -1.78]);
  drawBasket(pen, colors, 0.76, -0.62, 0.56, 3);
  heap(pen, things.red, 0.76, 1, 0.1);
}

const WIDE = 9.0;
const HIGH = 7.3;

// scheme-mode: semantic — bg tints the earth, foregrounds for cloth, painted bands, leaves and people
export const baobabTreeMarkets: PatternGenerator = {
  name: 'baobab-tree-markets',
  displayName: 'Baobab Tree Markets',
  description:
    'Giant baobabs with swollen trunks and carved, painted bands shelter whole markets: baskets, drums, melons, spices, a barber, a tailor, cloth in invented patterns, a school class in the shade, bats and hornbills in the crown and a library inside a trunk.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const treeSize = getParam(options, paramDefs, 'treeSize');
    const market = getParam(options, paramDefs, 'market');
    const crown = getParam(options, paramDefs, 'crown');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.092, 17);
    const [slideX, slideY, firstTree, firstStall, firstShow, firstPaint, order] = rolls(forkRand(rand), 7);
    // Each step shares no factor with the length of its list, so a walk through the list visits everything
    const stallStep = [5, 7, 11, 1][Math.floor(order * 4)];
    const showStep = [4, 5, 7, 2, 8][Math.floor(order * 5)];
    const treeStep = wrap(order * 13, 1) < 0.5 ? 1 : 5;
    const cellAt = forkPlaces(rand);
    const day = (hue: number, level: number, after: number) => near(look, hue, night ? after : level);
    const ground = lerpColor(bg, day(36, single ? 0.86 : 0.82, 0.24), night ? 0.5 : 0.62);
    const things: Things = {
      ground,
      path: lerpColor(ground, day(20, 0.7, 0.36), night ? 0.36 : 0.3),
      bark: lerpColor(day(18, single ? 0.38 : 0.42, 0.44), day(330, 0.5, 0.5), single ? 0 : 0.2),
      leaf: day(125, single ? 0.52 : 0.46, 0.46),
      grass: day(70, single ? 0.6 : 0.56, 0.4),
      wood: day(28, single ? 0.24 : 0.32, 0.56),
      white: toned(look, pale, night ? 0.92 : 0.99),
      red: day(6, single ? 0.46 : 0.5, 0.54),
      blue: day(215, single ? 0.32 : 0.42, 0.52),
      gold: day(45, single ? 0.74 : 0.72, 0.76),
      green: day(140, single ? 0.4 : 0.42, 0.5),
      plum: day(300, single ? 0.54 : 0.44, 0.52),
      coal: toned(look, ink, 0.06),
      clay: day(14, single ? 0.6 : 0.58, 0.6),
      lamp: near(look, 45, 0.86),
    };
    const { white, red, blue, gold, green, plum, coal } = things;
    const paints: (readonly string[])[] = [
      [white, red, coal, gold],
      [gold, blue, white, red],
      [red, white, gold, coal],
      [blue, gold, white, red],
      [coal, white, gold, red],
      [green, gold, white, coal],
      [plum, white, gold, red],
    ];
    const folk = { ...look, skins: look.skins.length > 3 ? [look.skins[2], look.skins[4], look.skins[1], look.skins[2]] : look.skins };
    const clothes = single ? [white, red, gold] : [red, gold, blue, white, plum, green];

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.024);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    pen.flat(ground, -halfX, -halfY, halfX * 2, halfY * 2);
    const offX = (slideX - 0.5) * WIDE;
    const offY = mix(-0.6, HIGH - 0.6, slideY);
    const [firstRow, lastRow] = [Math.floor((-halfY - offY) / HIGH) - 1, Math.ceil((halfY - offY) / HIGH) + 1];

    const cells = (row: number, draw: (x: number, y: number, col: number) => void) => {
      const shift = offX + wrap(row, 2) * WIDE * 0.5;
      for (let col = Math.floor((-halfX - shift) / WIDE - 0.6); (col - 0.6) * WIDE + shift < halfX; col++) draw(shift + col * WIDE, offY + row * HIGH, col);
    };

    // Paths, pebbles and tufts of dry grass
    for (let row = firstRow; row <= lastRow; row++) {
      const [upper, lower]: [Dot[], Dot[]] = [[], []];
      const [from, to] = [Math.floor((-halfX - offX) / 3) - 2, Math.ceil((halfX - offX) / 3) + 2];
      for (let i = from; i <= to; i++) {
        const [a, b] = rolls(cellAt(row, i, 2), 2);
        upper.push([offX + i * 3, offY + row * HIGH + mix(0.3, 0.7, a)]);
        lower.unshift([offX + i * 3, offY + row * HIGH + mix(1.9, 2.5, b)]);
      }
      pen.blob(things.path, [...upper, ...lower], 0);
    }
    for (let row = firstRow; row <= lastRow; row++) cells(row, (x, y, col) => {
      const [a, b, c] = rolls(cellAt(row, col, 1), 3);
      for (let i = 0; i < 9; i++) {
        const [dx, dy] = [(wrap(a + i * 0.618, 1) - 0.5) * WIDE, (wrap(b + i * 0.37, 1) - 0.4) * HIGH * 0.8];
        if (i % 3 === 0) pen.disc(deep(look, ground, 0.16), x + dx, y + dy, 0.12, 0.06);
        else for (const lean of [-0.2, -0.07, 0.07, 0.2]) pen.line(things.grass, 0.045, [x + dx, y + dy], [x + dx + lean, y + dy - 0.3 - c * 0.1 + Math.abs(lean) * 0.4]);
      }
    });

    for (let row = firstRow; row <= lastRow; row++) {
      if (offY + row * HIGH - 8.4 * treeSize > halfY || offY + row * HIGH + 2.8 < -halfY) continue;
      cells(row, (x, y, col) => {
        const place = cellAt(row, col);
        const [bandA, bandB, wild, flip, sizeRoll, jitter] = rolls(place, 6);
        const form = TRUNKS[wrap((col + row * 2) * treeStep + Math.floor(firstTree * TRUNKS.length), TRUNKS.length)];
        const wears = [0, 1].map(() => outfitOf(folk, forkRand(place), things.bark, ['none', 'scarf', 'cap', 'none'], clothes));
        const size = treeSize * mix(0.96, 1.06, sizeRoll);
        const own = paints.map((_, i) => paints[wrap(i + Math.floor(firstPaint * 7) + col * 2 + row, paints.length)]);
        pen.disc(withAlpha(ink, night ? 0.3 : 0.15), x + 0.3, y + 0.16, 3.9 * size, 0.72);
        pen.at(x + (jitter - 0.5) * 0.5, y, size, (tree) => {
          const crowns = forkRand(place);
          for (const [i, trunk] of form.entries()) {
            const spread = form.length > 1 ? 1.75 : trunk.high > 4 ? 2.1 : 2.5;
            drawCrown(tree, things, trunk.x + trunk.lean, -trunk.high, trunk.half[5], spread, crown, crowns, wrap(wild + i * 0.4, 1));
            tree.at(trunk.x, 0, 1, (p) => drawTrunk(p, things, trunk, own, [bandA, wrap(bandB + i * 0.3, 1)], wears[i]));
          }
        }, 0, flip < 0.5);
      });
      // Stalls on both sides of the trunks
      cells(row, (x, y, col) => {
        for (const side of [-1, 1]) {
          const place = cellAt(row, col, side + 4);
          const [there, roll, dy, weave] = rolls(place, 4);
          const wears = [0, 1].map(() => outfitOf(folk, forkRand(place), things.path, ['none', 'scarf', 'straw', 'cap', 'turban', 'none'], clothes));
          if (there * 0.92 > market) continue;
          const index = wrap((col * 2 + (side > 0 ? 1 : 0) + row * 5) * stallStep + Math.floor(firstStall * STALLS.length), STALLS.length);
          const own = paints.map((_, i) => paints[wrap(i * 3 + Math.floor(weave * 7), paints.length)]);
          pen.at(x + side * (3.0 + (treeSize - 1) * 1.4), y + 0.24 + dy * 0.3, 1.04, (stall) => STALLS[index](stall, things, own, wears, roll), 0, side < 0);
        }
      });
      cells(row, (x, y, col) => {
        const place = cellAt(row, col, 7);
        const [there, roll, dx, weave, flip] = rolls(place, 5);
        const wears = [0, 1, 2, 3, 4].map(() => outfitOf(folk, forkRand(place), things.path, ['none', 'scarf', 'none', 'cap', 'straw', 'none'], clothes));
        if (there * 0.9 > market) return;
        const own = paints.map((_, i) => paints[wrap(i * 2 + Math.floor(weave * 7), paints.length)]);
        pen.at(x + (dx - 0.5) * 1.2, y + 1.72, 1.04, (show) => SHOWS[wrap((col + row * 3) * showStep + Math.floor(firstShow * SHOWS.length), SHOWS.length)](show, things, own, wears, roll), 0, flip < 0.4);
      });
    }
    ctx.restore();
  },
};
