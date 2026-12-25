import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'clockSize', label: 'Clock Size', min: 0.85, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'mechanism', label: 'Mechanism (wheels, balls and crew)', min: 0.2, max: 1, step: 0.05, defaultValue: 0.8 },
  { type: 'slider', key: 'ornament', label: 'Ornament', min: 0.2, max: 1, step: 0.05, defaultValue: 0.75 },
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
  gold: string;
  bronze: string;
  silver: string;
  water: string;
  foam: string;
  red: string;
  blue: string;
  green: string;
  plum: string;
  paper: string;
  hide: string;
  wood: string;
}
type Dress = (k: number) => Outfit;

interface Work {
  /** How many wheels and balls, 0 to 1 */
  busy: number;
  ornament: number;
  /** Hours that have passed, 1 to 7 */
  hours: number;
  roll: number;
}

// ── Palace parts ─────────

/** A star with eight points: two squares, one turned */
const starPath = (c: Ctx, x: number, y: number, r: number, turn = 0) => {
  for (let i = 0; i < 16; i++) {
    const a = turn + (i / 16) * TAU;
    const reach = i % 2 ? r * 0.765 : r;
    if (i) c.lineTo(x + Math.cos(a) * reach, y + Math.sin(a) * reach);
    else c.moveTo(x + reach * Math.cos(a), y + reach * Math.sin(a));
  }
  c.closePath();
};

/** A horseshoe arch: straight jambs, then more than half a circle with a small point */
const archPath = (c: Ctx, x: number, foot: number, half: number, spring: number, bulge = 1.08) => {
  const r = half * bulge;
  const down = Math.sqrt(Math.max(0, r * r - half * half));
  const middle = spring - down;
  c.moveTo(x - half, foot);
  c.lineTo(x - half, spring);
  c.bezierCurveTo(x - r * 1.05, middle - r * 0.5, x - r * 0.6, middle - r * 0.92, x, middle - r * 1.1);
  c.bezierCurveTo(x + r * 0.6, middle - r * 0.92, x + r * 1.05, middle - r * 0.5, x + half, spring);
  c.lineTo(x + half, foot);
  c.closePath();
};

function drawDome(pen: Pen, color: string, trim: string, x: number, y: number, half: number, high: number) {
  const { look } = pen;
  const shape = (c: Ctx) => {
    c.moveTo(x - half * 0.86, y);
    c.bezierCurveTo(x - half * 1.36, y - high * 0.42, x - half * 0.5, y - high * 0.72, x, y - high);
    c.bezierCurveTo(x + half * 0.5, y - high * 0.72, x + half * 1.36, y - high * 0.42, x + half * 0.86, y);
    c.closePath();
  };
  pen.line(trim, 0.05, [x, y - high], [x, y - high - 0.26]);
  for (const [dy, r] of [[0.08, 0.075], [0.2, 0.05]] as const) pen.ball(trim, x, y - high - dy, r, r, 0, 0.012);
  pen.form(color, shape);
  pen.clip(shape, () => {
    pen.form(deep(look, color, 0.2), (c) => {
      c.moveTo(x + half * 0.3, y);
      c.quadraticCurveTo(x + half * 0.7, y - high * 0.5, x, y - high);
      c.lineTo(x + half * 1.4, y - high);
      c.lineTo(x + half * 1.4, y);
      c.closePath();
    }, 0);
    for (const k of [-0.62, -0.22, 0.22, 0.62]) pen.curve(light(look, color, 0.4), 0.022, [[x + half * k, y], [x + half * k * 1.3, y - high * 0.42], [x, y - high]]);
  });
  pen.box(trim, x - half * 1.02, y - 0.02, half * 2.04, 0.12, 0.03);
}

function drawColumn(pen: Pen, color: string, trim: string, x: number, top: number, foot: number, w: number) {
  pen.box(color, x - w / 2, top, w, foot - top, 0);
  pen.flat(deep(pen.look, color, 0.2), x + w * 0.12, top, w * 0.38, foot - top);
  pen.poly(trim, [[x - w * 0.9, top - w * 0.1], [x + w * 0.9, top - w * 0.1], [x + w * 0.55, top + w * 0.8], [x - w * 0.55, top + w * 0.8]]);
  pen.box(trim, x - w * 0.85, foot - w * 0.6, w * 1.7, w * 0.6, 0.02);
}

// ── Machine parts ─────────

/** A round wheel with teeth */
function drawGear(pen: Pen, color: string, x: number, y: number, r: number, turn = 0) {
  const teeth = Math.max(8, Math.round(r * 26));
  pen.form(color, (c) => {
    for (let i = 0; i < teeth * 4; i++) {
      const a = turn + (i / (teeth * 4)) * TAU;
      const reach = i % 4 < 2 ? r : r * 0.84;
      c.lineTo(x + Math.cos(a) * reach, y + Math.sin(a) * reach);
    }
    c.closePath();
  });
  pen.ball(deep(pen.look, color, 0.5), x, y, r * 0.6, r * 0.6, 0, 0);
  for (let i = 0; i < 6; i++) pen.line(color, r * 0.16, [x, y], [x + Math.cos(turn + i * 1.047) * r * 0.66, y + Math.sin(turn + i * 1.047) * r * 0.66]);
  pen.ball(color, x, y, r * 0.2, r * 0.2, 0, 0.012);
}

/** A tank cut open: water, a float and the rod or cord that the float moves */
function drawTank(pen: Pen, things: Things, x: number, y: number, w: number, h: number, level: number) {
  const { look } = pen;
  pen.box(deep(look, things.water, 0.62), x - w / 2, y - h, w, h, 0.05);
  const top = y - h * level;
  pen.flat(things.water, x - w / 2 + 0.05, top, w - 0.1, y - top - 0.05, 0.03);
  pen.curve(things.foam, 0.045, [[x - w / 2 + 0.06, top], [x - w * 0.2, top + 0.03], [x + w * 0.12, top - 0.02], [x + w / 2 - 0.06, top + 0.01]]);
  for (const [dx, dy] of [[-0.24, 0.4], [0.2, 0.62], [-0.06, 0.8]]) pen.disc(things.foam, x + dx * w, mix(top, y, dy), 0.03);
  pen.stroke(things.gold, 0.075, (c) => c.roundRect(x - w / 2, y - h, w, h, 0.05));
  pen.ball(things.red, x, top + 0.02, 0.17, 0.14);
  pen.flat(things.paper, x - 0.16, top + 0.0, 0.32, 0.045);
  return top - 0.1;
}

function drawGong(pen: Pen, things: Things, x: number, y: number, r: number, rings = true) {
  const { look } = pen;
  pen.line(things.bronze, 0.03, [x - r * 0.5, y - r * 1.25], [x - r * 0.4, y - r * 0.8]);
  pen.line(things.bronze, 0.03, [x + r * 0.5, y - r * 1.25], [x + r * 0.4, y - r * 0.8]);
  pen.ball(things.gold, x, y, r);
  pen.ball(deep(look, things.gold, 0.16), x, y, r * 0.72, r * 0.72, 0, 0.012);
  pen.ball(light(look, things.gold, 0.4), x - r * 0.06, y - r * 0.06, r * 0.3, r * 0.3, 0, 0);
  if (rings) for (const [k, side] of [[1.28, 0], [1.56, 0], [1.28, 1], [1.56, 1]]) pen.arc(things.paper, 0.035, x, y, r * k, side * Math.PI - 0.5, side * Math.PI + 0.5);
}

/** A channel for balls, with the balls on their way */
function drawTrack(pen: Pen, things: Things, path: readonly Dot[], busy: number) {
  const { look } = pen;
  pen.stroke(deep(look, things.bronze, 0.6), 0.15, (c) => path.forEach((point) => c.lineTo(...point)));
  pen.stroke(things.bronze, 0.1, (c) => path.forEach((point) => c.lineTo(...point)));
  const parts = path.slice(1).map((to, i) => [path[i], to] as const);
  parts.forEach(([from, to], i) => {
    for (const t of busy > 0.6 ? [0.24, 0.72] : [i % 2 ? 0.3 : 0.66]) {
      if (Math.abs(from[1] - to[1]) > Math.abs(from[0] - to[0]) * 2) continue;
      const [x, y] = between(from, to, t);
      pen.ball(things.silver, x, y - 0.14, 0.095);
      pen.disc(look.pale, x - 0.03, y - 0.17, 0.025);
    }
  });
}

function drawBowl(pen: Pen, things: Things, x: number, y: number, w: number, full: boolean, tilt = 0) {
  pen.at(x, y, w, (bowl) => {
    if (full) bowl.ball(things.water, 0, -0.34, 0.46, 0.13, 0, 0);
    else bowl.ball(deep(pen.look, things.gold, 0.55), 0, -0.34, 0.46, 0.12, 0, 0);
    bowl.form(things.gold, (c) => {
      c.moveTo(-0.5, -0.36);
      c.bezierCurveTo(-0.46, 0.06, 0.46, 0.06, 0.5, -0.36);
      c.quadraticCurveTo(0, -0.18, -0.5, -0.36);
    }, 0.05);
    if (full) bowl.curve(things.foam, 0.06, [[-0.36, -0.36], [0, -0.42], [0.36, -0.36]]);
  }, tilt);
}

/** A row of bowls: the full ones tell the hour */
const bowls = (pen: Pen, things: Things, x: number, y: number, step: number, w: number, hours: number, count = 8) => {
  for (let i = 0; i < count; i++) drawBowl(pen, things, x + (i - (count - 1) / 2) * step, y, w, i < hours);
};

const pour = (pen: Pen, things: Things, from: Dot, to: Dot, wide = 0.09) => {
  const path: Dot[] = [from, [mix(from[0], to[0], 0.75), mix(from[1], to[1], 0.2)], to];
  pen.curve(things.water, wide, path);
  pen.curve(things.foam, wide * 0.32, path.map(([x, y]): Dot => [x - wide * 0.18, y]));
  for (const dx of [-0.08, 0.02, 0.1]) pen.disc(things.foam, to[0] + dx, to[1] - 0.02, 0.05);
};

function drawPeacock(pen: Pen, things: Things, ornament: number, ball: boolean) {
  const { look } = pen;
  const plumes = 13;
  for (const layer of [0, 1]) for (let i = 0; i < plumes - layer; i++) {
    const a = -Math.PI * (0.06 + ((i + layer * 0.5) / (plumes - 1)) * 0.88);
    const reach = layer ? 1.06 : 1.5;
    const [cx, cy] = [Math.cos(a), Math.sin(a)];
    const [ex, ey] = [cx * reach, cy * reach - 0.62];
    pen.line(layer ? things.gold : things.green, 0.09, [cx * 0.2, -0.62 + cy * 0.2], [ex, ey]);
    pen.ball(layer ? things.blue : things.green, ex, ey, 0.21, 0.155, a);
    pen.ball(things.gold, ex, ey, 0.13, 0.1, a, 0);
    pen.ball(ornament > 0.4 ? things.red : things.blue, ex + cx * 0.03, ey + cy * 0.03, 0.065, 0.055, a, 0);
  }
  for (const x of [-0.08, 0.1]) pen.line(things.gold, 0.045, [x, -0.24], [x, 0]);
  pen.blob(things.blue, [[-0.34, -0.5], [-0.16, -0.76], [0.14, -0.74], [0.32, -0.5], [0.12, -0.2], [-0.16, -0.22]]);
  pen.limb(things.blue, [[0.08, -0.58], [0.22, -0.98], [0.14, -1.3], [0.24, -1.44]], [0.17, 0.095, 0.08, 0.12]);
  for (const dx of [-0.1, 0, 0.1]) {
    pen.line(things.gold, 0.02, [0.2, -1.52], [0.18 + dx, -1.74]);
    pen.ball(things.gold, 0.18 + dx, -1.76, 0.04, 0.04, 0, 0.01);
  }
  pen.facet(things.gold, [0.33, -1.5], [0.52, -1.44], [0.33, -1.38]);
  pen.disc(look.pale, 0.27, -1.47, 0.045);
  pen.disc(look.ink, 0.28, -1.47, 0.026);
  if (ball) {
    pen.ball(things.silver, 0.6, -1.38, 0.09);
    for (const [dx, dy] of [[0.02, -0.16], [-0.12, -0.12]]) pen.line(things.paper, 0.022, [0.6 + dx, -1.38 + dy], [0.6 + dx * 1.2, -1.38 + dy * 1.7]);
  }
}

function drawFalcon(pen: Pen, things: Things) {
  pen.limb(things.bronze, [[-0.3, 0.02], [-0.1, -0.16], [0.02, -0.5]], [0.08, 0.17, 0.13]);
  pen.blob(deep(pen.look, things.bronze, 0.3), [[-0.34, 0.04], [-0.12, -0.36], [0.06, -0.3], [0, -0.02]]);
  pen.facet(things.gold, [0.13, -0.6], [0.3, -0.5], [0.12, -0.44]);
  pen.disc(pen.look.ink, 0.06, -0.55, 0.03);
}

const robed = (wear: Outfit, look: Look, colors: readonly string[], k: number): Outfit => {
  const low = colors[k % colors.length];
  return { ...wear, dress: 'robe', low, top: distinct(low, [...colors.slice(k + 1), look.pale], 80), trim: distinct(low, [look.pale, look.ink], 80), cap: k % 3 === 2 ? 'tarboosh' : 'turban', striped: false };
};

// ── Six clocks. Each stands on y = 0, 4 units wide and up to 4.6 high. ─────────

type Clock = (pen: Pen, things: Things, dress: Dress, work: Work) => void;

const plinth = (pen: Pen, things: Things, half: number, high: number, color: string, ornament: number) => {
  pen.box(color, -half, -high, half * 2, high, 0.03);
  pen.box(things.gold, -half - 0.08, -high - 0.08, half * 2 + 0.16, 0.13, 0.03);
  pen.box(things.gold, -half - 0.08, -0.1, half * 2 + 0.16, 0.12, 0.03);
  if (ornament < 0.35 || high < 0.4) return;
  const count = Math.max(3, Math.round((half * 2) / 0.62));
  const r = Math.min(0.24, (high - 0.2) * 0.42);
  for (let i = 0; i < count; i++) {
    const x = -half + ((i + 0.5) / count) * half * 2;
    pen.form(i % 2 ? things.gold : light(pen.look, color, 0.5), (c) => starPath(c, x, -high / 2, r), 0.012);
    if (pen.pixel > 40) pen.form(color, (c) => starPath(c, x, -high / 2, r * 0.5), 0);
  }
};

const CLOCKS: readonly Clock[] = [
  // The elephant: a bowl sinks in its belly, a bird lets go of a ball, the trunk strikes the gong
  (pen, things, dress, { busy, ornament, hours }) => {
    const { look } = pen;
    pen.line(things.wood, 0.1, [1.5, 0], [1.5, -2.5]);
    pen.line(things.wood, 0.1, [2.1, 0], [2.1, -2.5]);
    pen.line(things.wood, 0.11, [1.36, -2.5], [2.24, -2.5]);
    drawGong(pen, things, 1.8, -1.72, 0.5);
    pen.at(-0.42, 0, 2.28, (animal) => {
      drawElephant(animal, things.hide, things.red, things.gold, [[0.62, -0.72], [0.74, -0.52], [0.8, -0.66], [0.8, -0.78]]);
      animal.line(things.wood, 0.03, [0.76, -0.86], [0.88, -0.74]);
      animal.ball(things.red, 0.89, -0.735, 0.045, 0.045, 0, 0.012);
    }, 0, false, 0.012);
    // A round window into the belly
    pen.ball(things.gold, -0.72, -1.16, 0.52, 0.48);
    pen.ball(deep(look, things.water, 0.62), -0.72, -1.16, 0.43, 0.39, 0, 0.012);
    pen.clip((c) => c.ellipse(-0.72, -1.16, 0.43, 0.39, 0, 0, TAU), () => {
      pen.flat(things.water, -1.2, -1.16, 1, 0.5);
      pen.curve(things.foam, 0.04, [[-1.2, -1.15], [-0.8, -1.18], [-0.2, -1.15]]);
      drawBowl(pen, things, -0.72, -0.92, 0.46, true, 0.2);
    });
    pen.line(things.gold, 0.035, [-0.72, -1.3], [-0.72, -2.3]);
    // The pavilion on its back
    pen.box(things.blue, -1.46, -2.42, 1.7, 0.34, 0.03);
    for (let i = 0; i < 6; i++) pen.disc(i % 2 ? things.gold : things.paper, -1.3 + i * 0.28, -2.25, 0.06);
    pen.flat(deep(look, things.plum, 0.45), -1.3, -3.4, 1.38, 1);
    pen.at(-0.68, -2.4, 0.88, (scribe) => drawPerson(scribe, dress(0), { hip: [-0.04, -0.16], neck: [-0.02, -0.5], hands: [[0.22, -0.34], [0.26, -0.28]], feet: [[0.26, 0], [0.18, 0]], nod: 0.14 }, (p) => p.line(things.paper, 0.035, [0.2, -0.4], [0.42, -0.14])));
    for (const x of [-1.36, 0.14]) drawColumn(pen, things.paper, things.gold, x, -3.4, -2.4, 0.13);
    pen.box(things.gold, -1.56, -3.54, 1.9, 0.16, 0.03);
    drawDome(pen, things.green, things.gold, -0.61, -3.54, 0.72, 0.72);
    pen.at(0.34, -3.52, 0.62, (bird) => drawFalcon(bird, things));
    pen.ball(things.silver, 0.6, -3.62, 0.1);
    if (busy > 0.3) drawTrack(pen, things, [[0.44, -3.2], [1.2, -3.02], [1.2, -2.9], [0.62, -2.72]], busy);
    // The driver sits behind the ears
    pen.at(0.34, -2.02, 0.74, (man) => drawPerson(man, dress(1), { hip: [0, -0.1], neck: [0.02, -0.43], hands: [[0.3, -0.56], [0.24, -0.4]], feet: [[0.1, 0.26], [0.18, 0.24]] }));
    if (ornament > 0.3) bowls(pen, things, -0.4, 0.02, 0.34, 0.3, hours, 7);
  },
  // The peacock: it spits a ball that rolls down to a bell
  (pen, things, dress, { busy, ornament, hours }) => {
    const { look } = pen;
    plinth(pen, things, 1.9, 0.52, things.plum, ornament);
    drawColumn(pen, things.paper, things.gold, -0.5, -2.1, -0.6, 0.34);
    // Lower and upper basin
    pour(pen, things, [-1.02, -2.14], [-1.24, -1.08]);
    pour(pen, things, [0.0, -2.14], [0.2, -1.08]);
    pen.form(things.gold, (c) => {
      c.moveTo(-1.56, -1.12);
      c.bezierCurveTo(-1.4, -0.5, 0.4, -0.5, 0.56, -1.12);
      c.closePath();
    });
    pen.ball(things.water, -0.5, -1.12, 1.02, 0.12, 0, 0.02);
    pen.curve(things.foam, 0.035, [[-1.3, -1.13], [-0.8, -1.08], [-0.2, -1.14], [0.3, -1.1]]);
    pen.form(things.gold, (c) => {
      c.moveTo(-1.16, -2.2);
      c.bezierCurveTo(-1.0, -1.8, 0, -1.8, 0.16, -2.2);
      c.closePath();
    });
    pen.ball(things.water, -0.5, -2.2, 0.62, 0.09, 0, 0.02);
    pen.at(-0.5, -2.2, 1.18, (bird) => drawPeacock(bird, things, ornament, true), 0, false, 0.018);
    // From the beak through a funnel, down the ramps, against the bell
    pen.poly(things.gold, [[0.1, -3.5], [0.62, -3.5], [0.44, -3.2], [0.28, -3.2]]);
    const down: Dot[] = [[0.36, -3.2], [0.36, -2.92], [1.7, -2.62], [1.7, -2.44], [0.82, -2.18], [0.82, -2.0], [1.62, -1.76]];
    drawTrack(pen, things, down, busy);
    pen.line(things.wood, 0.08, [1.98, -0.6], [1.98, -2.24]);
    pen.line(things.wood, 0.08, [1.98, -2.24], [1.5, -2.24]);
    pen.form(things.gold, (c) => {
      c.moveTo(1.3, -1.06);
      c.bezierCurveTo(1.44, -1.2, 1.34, -1.6, 1.62, -1.6);
      c.bezierCurveTo(1.9, -1.6, 1.8, -1.2, 1.94, -1.06);
      c.closePath();
    });
    pen.ball(things.bronze, 1.62, -1.02, 0.09);
    for (const [k, side] of [[0.52, 0], [0.52, 1]]) pen.arc(things.paper, 0.035, 1.62, -1.3, k, side * Math.PI - 0.5, side * Math.PI + 0.4);
    if (busy > 0.45) {
      drawGear(pen, things.bronze, 1.05, -0.94, 0.3, 0.2);
      drawGear(pen, things.gold, 0.7, -0.76, 0.18);
    }
    bowls(pen, things, 0, 0.02, 0.46, 0.4, hours, 8);
    void look;
    pen.at(-1.66, -0.6, 0.66, (man) => drawPerson(man, dress(0), { hip: [0, -0.45], neck: [0.02, -0.77], hands: [[0.24, -0.98], [0.2, -0.72]], feet: [[-0.08, 0], [0.08, 0]], nod: -0.3, mood: 'wow' }));
  },
  // The castle: every hour one more door opens, falcons drop balls into vases
  (pen, things, dress, { busy, ornament, hours, roll }) => {
    const { look } = pen;
    const wall = things.red;
    pen.box(wall, -1.95, -3.5, 3.9, 3.5, 0.03);
    for (const x of [-1.95, 1.95]) {
      pen.box(deep(look, wall, 0.16), x - 0.26, -3.9, 0.52, 3.9, 0.03);
      drawDome(pen, things.blue, things.gold, x, -3.9, 0.34, 0.6);
      pen.form(deep(look, wall, 0.7), (c) => archPath(c, x, -2.9, 0.11, -3.3), 0.014);
    }
    drawDome(pen, things.green, things.gold, 0, -3.5, 0.78, 0.86);
    pen.box(things.gold, -1.72, -3.56, 3.44, 0.13, 0.03);
    // A sun wanders along the top
    for (let i = 0; i < 9; i++) pen.disc(things.gold, -1.44 + i * 0.36, -3.26, 0.035);
    const sun = -1.44 + (hours / 8) * 2.88;
    pen.form(things.gold, (c) => starPath(c, sun, -3.26, 0.17), 0.014);
    // Doors
    for (let row = 0; row < 2; row++) for (let i = 0; i < 6; i++) {
      const x = -1.4 + i * 0.56;
      const y = -2.36 + row * 0.86;
      const open = row * 6 + i < hours + 2;
      pen.form(things.gold, (c) => archPath(c, x, y, 0.23, y - 0.36), 0.016);
      pen.form(open ? deep(look, things.blue, 0.62) : things.green, (c) => archPath(c, x, y, 0.17, y - 0.34), 0.012);
      if (open) pen.at(x, y - 0.01, 0.5, (small) => {
        const low = [things.paper, things.gold, things.plum][(i + row) % 3];
        small.form(low, (c) => {
          c.moveTo(-0.08, -0.62);
          c.lineTo(0.08, -0.62);
          c.lineTo(0.22, 0);
          c.lineTo(-0.22, 0);
          c.closePath();
        }, 0.03);
        small.ball(look.skins[(i + row) % look.skins.length], 0, -0.74, 0.14, 0.15, 0, 0.03);
        small.box(distinct(low, [things.red, things.paper], 80), -0.16, -0.98, 0.32, 0.16, 0.07, 0.03);
      });
      else pen.disc(things.gold, x + 0.09, y - 0.2, 0.025);
    }
    // Falcons, balls and vases
    for (const side of [-1, 1]) {
      pen.box(things.gold, side * 1.32 - 0.24, -1.14, 0.48, 0.1, 0.02);
      pen.at(side * 1.36, -1.16, 0.6, (bird) => drawFalcon(bird, things), 0, side > 0);
      pen.ball(things.silver, side * 1.1, -0.96 + (side > 0 ? roll * 0.16 : 0), 0.085);
      pen.blob(things.gold, [[side * 1.1 - 0.16, -0.66], [side * 1.1 + 0.16, -0.66], [side * 1.1 + 0.12, -0.52], [side * 1.1 + 0.25, -0.28], [side * 1.1 + 0.12, -0.02], [side * 1.1 - 0.12, -0.02], [side * 1.1 - 0.25, -0.28], [side * 1.1 - 0.12, -0.52]]);
    }
    // A tank in the middle moves it all
    const float = drawTank(pen, things, 0, -0.08, 1.16, 1.02, 0.4 + hours * 0.055);
    pen.line(things.gold, 0.045, [0, float], [0, -1.2]);
    if (busy > 0.4) {
      drawGear(pen, things.bronze, 0.0, -1.2, 0.24, roll);
      drawGear(pen, things.gold, 0.38, -1.24, 0.17, roll + 0.2);
    }
    if (ornament > 0.45) for (let i = 0; i < 11; i++) pen.form(i % 2 ? things.gold : things.paper, (c) => starPath(c, -1.6 + i * 0.32, -2.94, 0.13), 0.01);
    if (busy > 0.55) for (const [k, x] of [-1.72, 1.72].entries()) pen.at(x, 0, 0.62, (man) => drawPerson(man, dress(k), { hip: [0, -0.45], neck: [0.02, -0.77], hands: [[0.3, -0.82], [0.24, -0.6]], feet: [[-0.08, 0], [0.08, 0]], mood: k ? 'blow' : 'sing' }, (p) => {
      if (k) p.limb(things.gold, [[0.1, -0.86], [0.6, -1.02]], [0.02, 0.05]);
      else {
        p.ball(things.wood, 0.3, -0.56, 0.12, 0.2);
        p.disc(things.paper, 0.36, -0.56, 0.07, 0.17);
      }
    }), 0, k === 1);
  },
  // The scribe: the float turns the table, the pen points at the bowls, a ball runs around
  (pen, things, dress, { busy, ornament, hours, roll }) => {
    const { look } = pen;
    plinth(pen, things, 1.86, 0.46, things.green, ornament);
    const float = drawTank(pen, things, -0.1, -0.56, 1.5, 1.24, 0.34 + hours * 0.06);
    pen.line(things.gold, 0.06, [-0.1, float], [-0.1, -1.98]);
    for (const x of [-1.2, 1.0]) drawColumn(pen, things.paper, things.gold, x, -1.82, -0.54, 0.2);
    if (busy > 0.35) {
      drawGear(pen, things.gold, 0.42, -1.96, 0.28, roll);
      drawGear(pen, things.bronze, -0.52, -1.98, 0.22, roll + 0.3);
    }
    // A round table with bowls along its rim
    pen.form(things.red, (c) => {
      c.ellipse(-0.1, -2.36, 1.62, 0.34, 0, 0, Math.PI);
      c.lineTo(-1.72, -2.52);
      c.ellipse(-0.1, -2.52, 1.62, 0.34, 0, Math.PI, 0, true);
      c.closePath();
    });
    pen.ball(things.paper, -0.1, -2.52, 1.62, 0.34);
    pen.ball(light(look, things.gold, 0.2), -0.1, -2.52, 1.2, 0.23, 0, 0.014);
    const spots = Array.from({ length: 10 }, (_, i) => ({ i, a: -Math.PI * 0.5 + ((i + 0.5) / 10) * TAU })).sort((p, q) => Math.sin(p.a) - Math.sin(q.a));
    const place = ({ i, a }: { i: number; a: number }) => drawBowl(pen, things, -0.1 + Math.cos(a) * 1.4, -2.44 + Math.sin(a) * 0.28, 0.3, i < hours + 1);
    spots.filter(({ a }) => Math.sin(a) < 0).forEach(place);
    const point = -Math.PI * 0.5 + ((hours + 0.5) / 10) * TAU;
    pen.at(-0.1, -2.46, 1.16, (man) => {
      const right = Math.cos(point) >= 0 ? 1 : -1;
      const tip: Dot = [right * Math.abs(Math.cos(point)) * 1.06, Math.sin(point) * 0.24 - 0.12];
      man.at(0, 0, 1, (figure) => drawPerson(figure, dress(0), { hip: [-0.02, -0.18], neck: [0.03, -0.52], hands: [[0.2, -0.36], [0.3, -0.36]], feet: [[0.28, 0], [0.2, 0.02]], nod: 0.1 }), 0, right < 0);
      man.line(things.blue, 0.045, [right * 0.26, -0.42], tip);
      man.facet(things.paper, [right * 0.26, -0.42], [right * 0.06, -0.66], [right * 0.2, -0.36]);
    });
    // Slender posts carry a dome
    for (const x of [-1.5, 1.3]) pen.line(things.gold, 0.08, [x, -2.4], [x, -3.86]);
    pen.box(things.gold, -1.7, -3.98, 3.2, 0.16, 0.03);
    if (ornament > 0.4) for (let i = 0; i < 9; i++) pen.form(i % 2 ? things.blue : things.paper, (c) => {
      c.arc(-1.54 + i * 0.36, -3.82, 0.17, 0, Math.PI);
      c.closePath();
    }, 0.012);
    drawDome(pen, things.plum, things.gold, -0.1, -3.98, 1.0, 0.72);
    spots.filter(({ a }) => Math.sin(a) >= 0).forEach(place);
    drawTrack(pen, things, [[1.5, -3.3], [1.5, -2.96], [2.12, -2.76], [2.12, -2.5], [1.62, -2.24], [1.62, -2.0], [2.0, -1.84]], busy);
    drawGong(pen, things, 1.72, -1.2, 0.36);
    pen.line(things.wood, 0.07, [1.36, -1.64], [2.12, -1.64]);
    pen.line(things.wood, 0.07, [2.12, -0.5], [2.12, -1.64]);
  },
  // The water wheel: bowls on both sides fill, tip and ring the bells
  (pen, things, dress, { busy, ornament, hours, roll }) => {
    const { look } = pen;
    const [x, y, r] = [-0.36, -2.0, 1.5];
    pen.poly(things.wood, [[x - 0.14, y], [x + 0.14, y], [x + 0.9, 0], [x + 0.62, 0]]);
    pen.poly(things.wood, [[x - 0.14, y], [x + 0.14, y], [x - 0.62, 0], [x - 0.9, 0]]);
    // The channel above, the pool below
    pen.box(things.wood, -2.1, -3.98, 1.9, 0.18, 0.02);
    pen.flat(things.water, -2.1, -4.04, 1.9, 0.1);
    pen.line(things.wood, 0.1, [-1.94, -3.8], [-1.94, 0]);
    const rim = (color: string, k: number, w: number) => pen.stroke(color, w, (c) => c.arc(x, y, r * k, 0, TAU));
    rim(deep(look, things.gold, 0.66), 1, 0.24);
    rim(things.gold, 1, 0.18);
    const spokes = 12;
    for (let i = 0; i < spokes; i++) {
      const a = roll + (i / spokes) * TAU;
      pen.line(things.gold, 0.065, [x + Math.cos(a) * 0.4, y + Math.sin(a) * 0.4], [x + Math.cos(a) * r, y + Math.sin(a) * r]);
    }
    if (ornament > 0.35) {
      pen.form(things.blue, (c) => starPath(c, x, y, r * 0.66, roll), 0.03);
      pen.form(things.paper, (c) => starPath(c, x, y, r * 0.5, roll), 0.016);
      pen.form(things.red, (c) => starPath(c, x, y, r * 0.38, roll), 0.016);
    }
    pen.ball(things.gold, x, y, 0.26);
    for (let i = 0; i < spokes; i++) {
      const a = roll + ((i + 0.5) / spokes) * TAU;
      const full = Math.cos(a) > 0.1 && Math.sin(a) < 0.85;
      const [bx, by] = [x + Math.cos(a) * r * 1.02, y + Math.sin(a) * r * 1.02];
      pen.at(bx, by, 0.36, (pot) => {
        pot.blob(things.red, [[-0.26, -0.44], [0.26, -0.44], [0.2, -0.28], [0.46, 0.1], [0.2, 0.44], [-0.2, 0.44], [-0.46, 0.1], [-0.2, -0.28]], 0.06);
        if (full) pot.ball(things.water, 0, -0.42, 0.24, 0.09, 0, 0);
      }, full ? 0 : Math.sin(a) > 0 ? 2.6 : -1.2);
    }
    pour(pen, things, [-0.22, -3.98], [x + 0.5, y - r - 0.12], 0.12);
    // Steps with bowls and bells
    for (let i = 0; i < 4; i++) {
      const [bx, by] = [1.72 - (i % 2) * 0.34, -3.5 + i * 0.82];
      pen.box(things.wood, bx - 0.36, by, 0.72, 0.1, 0.02);
      drawBowl(pen, things, bx, by + 0.02, 0.62, i < hours / 2, i < hours / 2 && busy > 0.5 ? 0.24 : 0);
      if (i < hours / 2 && i < 3) pour(pen, things, [bx + 0.28, by - 0.14], [1.72 - ((i + 1) % 2) * 0.34 + 0.12, by + 0.64], 0.07);
    }
    pen.line(things.wood, 0.09, [2.12, -3.9], [2.12, 0]);
    pen.line(things.wood, 0.07, [1.2, -3.9], [2.16, -3.9]);
    pen.box(things.water, -1.9, -0.26, 3.1, 0.26, 0.04);
    pen.curve(things.foam, 0.04, [[-1.8, -0.24], [-1.0, -0.2], [0, -0.25], [1.1, -0.21]]);
    pen.at(1.62, -0.0, 0.78, (man) => drawPerson(man, dress(0), { hip: [0, -0.45], neck: [-0.03, -0.77], hands: [[-0.3, -0.84], [-0.24, -0.5]], feet: [[-0.08, 0], [0.08, 0]], arms: [-1, -1], back: true }, (p) => {
      p.line(things.wood, 0.035, [-0.3, -0.84], [-0.48, -1.0]);
      p.ball(things.red, -0.5, -1.02, 0.06);
    }));
    drawGong(pen, things, 1.0, -0.98, 0.3, busy > 0.3);
    pen.line(things.wood, 0.05, [1.0, -1.34], [1.0, -1.4]);
  },
  // The boat of the musicians: it sinks a little every hour, then a ball wakes the band
  (pen, things, dress, { busy, ornament, hours, roll }) => {
    const { look } = pen;
    pen.box(things.blue, -2.0, -0.92, 4, 0.92, 0.06);
    pen.box(things.gold, -2.08, -1.02, 4.16, 0.14, 0.03);
    if (ornament > 0.35) for (let i = 0; i < 7; i++) pen.form(i % 2 ? things.gold : things.paper, (c) => starPath(c, -1.65 + i * 0.55, -0.42, 0.2), 0.012);
    const sink = hours * 0.025;
    pen.at(0, -1.08 + sink, 1, (boat) => {
      // Tower in the boat with a tank and a bird on top
      drawColumn(boat, things.paper, things.gold, -0.42, -2.1, -0.4, 0.13);
      drawColumn(boat, things.paper, things.gold, 0.42, -2.1, -0.4, 0.13);
      const float = drawTank(boat, things, 0, -0.96, 0.6, 1.0, 0.3 + hours * 0.07);
      boat.line(things.gold, 0.035, [0, float], [0, -2.16]);
      boat.box(things.gold, -0.62, -2.24, 1.24, 0.15, 0.03);
      drawDome(boat, things.red, things.gold, 0, -2.24, 0.5, 0.62);
      drawTrack(boat, things, [[0.56, -2.3], [1.3, -2.06], [1.3, -1.9], [0.8, -1.74], [0.8, -1.6], [1.4, -1.44]], busy);
      drawGong(boat, things, 1.72, -1.6, 0.3);
      boat.line(things.wood, 0.06, [1.72, -2.0], [1.72, -2.5]);
      boat.limb(things.wood, [[1.72, -2.5], [1.95, -1.6], [1.9, -0.8]], [0.045, 0.05, 0.05]);
      if (busy > 0.4) {
        drawGear(boat, things.bronze, -0.92, -2.02, 0.26, roll);
        drawGear(boat, things.gold, -0.62, -1.78, 0.17, roll);
      }
      const band = [-1.28, -0.74, 0.76, 1.24];
      band.forEach((x, k) => boat.at(x, -0.24, 0.94, (man) => drawPerson(man, dress(k), { hip: [0, -0.2], neck: [0.02, -0.53], hands: [[0.26, -0.44], [0.22, -0.36]], feet: [[0.2, 0], [0.14, 0]], mood: k === 1 ? 'blow' : 'sing' }, (p) => {
        if (k === 0) { // Lute
          p.limb(things.wood, [[0.2, -0.32], [0.46, -0.56]], [0.1, 0.02]);
          p.disc(look.ink, 0.22, -0.34, 0.035);
        } else if (k === 1) p.limb(things.gold, [[0.12, -0.62], [0.5, -0.5]], [0.018, 0.03]);
        else if (k === 2) {
          p.ball(things.wood, 0.28, -0.3, 0.12, 0.2);
          p.disc(things.paper, 0.34, -0.3, 0.07, 0.17);
        } else for (let i = 0; i < 4; i++) p.line(things.gold, 0.02, [0.18 + i * 0.06, -0.62 + i * 0.05], [0.18 + i * 0.06, -0.2]);
      }), 0, k > 1));
      const hull = (c: Ctx) => {
        c.moveTo(-1.95, -0.86);
        c.quadraticCurveTo(-1.7, -0.4, -1.4, -0.4);
        c.lineTo(1.4, -0.4);
        c.quadraticCurveTo(1.7, -0.4, 1.95, -0.86);
        c.bezierCurveTo(1.86, 0.1, 1.3, 0.26, 0.9, 0.26);
        c.lineTo(-0.9, 0.26);
        c.bezierCurveTo(-1.3, 0.26, -1.86, 0.1, -1.95, -0.86);
      };
      boat.form(things.red, hull);
      boat.clip(hull, () => {
        boat.flat(things.gold, -2, -0.42, 4, 0.1);
        for (let i = 0; i < 9; i++) boat.disc(things.gold, -1.44 + i * 0.36, -0.14, 0.06);
      });
      for (const side of [-1, 1]) boat.ball(things.gold, side * 1.95, -0.92, 0.12);
    });
    // Water in front of the hull
    pen.form(things.water, (c) => {
      c.moveTo(-1.94, -1.0);
      for (let i = 0; i < 8; i++) c.quadraticCurveTo(-1.94 + (i + 0.5) * 0.485, -1.18 + (i % 2) * 0.12, -1.94 + (i + 1) * 0.485, -1.04);
      c.lineTo(1.94, -0.9);
      c.lineTo(-1.94, -0.9);
      c.closePath();
    }, 0.014);
    pen.curve(things.foam, 0.035, [[-1.6, -0.98], [-1.0, -1.02], [-0.4, -0.96], [0.4, -1.02], [1.4, -0.97]]);
  },
];

// ── Walls ─────────

/** Stars and crosses in rows, the oldest of all star tilings */
function drawStarTiles(pen: Pen, x0: number, y0: number, x1: number, y1: number, cell: number, colors: { joint: string; stars: readonly string[]; cross: string }, detail: boolean) {
  pen.flat(colors.cross, x0, y0, x1 - x0, y1 - y0);
  const [i0, i1] = [Math.floor(x0 / cell) - 1, Math.ceil(x1 / cell) + 1];
  const [j0, j1] = [Math.floor(y0 / cell) - 1, Math.ceil(y1 / cell) + 1];
  const count = colors.stars.length;
  colors.stars.forEach((color, k) => pen.form(color, (c) => {
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) if (wrap(i + j * 2, count) === k) starPath(c, i * cell, j * cell, cell * 0.5);
  }, 0.02, colors.joint));
  if (!detail) return;
  pen.form(colors.cross, (c) => {
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) starPath(c, i * cell, j * cell, cell * 0.22, Math.PI / 8);
  }, 0);
  pen.form(colors.stars[0], (c) => {
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) starPath(c, (i + 0.5) * cell, (j + 0.5) * cell, cell * 0.13);
  }, 0);
}

const WIDE = 5.7;
const HIGH = 6.75;

// scheme-mode: semantic — bg tints the palace walls, foregrounds for tiles, machines and people
export const waterClockAutomata: PatternGenerator = {
  name: 'water-clock-automata',
  displayName: 'Water Clock Automata',
  description:
    'Palace water clocks full of small machines under horseshoe arches: an elephant that strikes a gong, a peacock that spits a ball, a scribe on a turning table, sinking bowls, floats, domes, star tiles, a keeper with an oil can and a waiting cat.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const clockSize = getParam(options, paramDefs, 'clockSize');
    const mechanism = getParam(options, paramDefs, 'mechanism');
    const ornament = getParam(options, paramDefs, 'ornament');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.148 * clockSize, 24);
    const [slideX, slideY, firstHue, ...lots] = rolls(forkRand(rand), 3 + CLOCKS.length);
    const order = CLOCKS.map((clock, i) => ({ clock, lot: lots[i] })).sort((a, b) => a.lot - b.lot).map(({ clock }) => clock);
    const cellAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.02);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const offX = (slideX - 0.5) * WIDE;
    // A clock is never cut in half by the middle of the picture
    const offY = mix(2.45, 3.1, slideY);
    const colors = single ? [look.brights[0], look.brights[1], look.brights[2]] : look.brights;
    const things: Things = {
      gold: near(look, 45, night ? 0.76 : 0.72),
      bronze: near(look, 28, night ? 0.56 : 0.5),
      silver: toned(look, pale, 0.86),
      water: near(look, 200, single ? 0.62 : 0.6),
      foam: toned(look, pale, 0.96),
      red: near(look, 6, single ? 0.5 : 0.48),
      blue: near(look, 215, single ? 0.36 : 0.44),
      green: near(look, 150, single ? 0.56 : 0.48),
      plum: near(look, 300, single ? 0.44 : 0.46),
      paper: toned(look, pale, night ? 0.94 : 0.98),
      hide: toned(look, lerpColor(near(look, 220, 0.6), pale, 0.24), 0.62),
      wood: near(look, 28, night ? 0.44 : 0.42),
    };
    const robes = single ? [things.paper, things.red, toned(look, look.brights[0], 0.76)] : [things.paper, things.red, things.green, things.gold, things.blue, things.plum];
    const plaster = night ? toned(look, lerpColor(bg, near(look, 210, 0.4), 0.5), 0.18) : lerpColor(bg, near(look, 40, 0.86), single ? 0.1 : 0.35);
    const tile = (level: number, k: number) => (night ? toned(look, lerpColor(bg, colors[wrap(k + Math.floor(firstHue * 7), colors.length)], 0.6), 0.16 + level * 0.18) : lerpColor(bg, toned(look, colors[wrap(k + Math.floor(firstHue * 7), colors.length)], 0.5), 0.34 + level * 0.4));
    const fine = unit > 34;

    for (let row = Math.floor((-halfY - offY) / HIGH); row <= Math.ceil((halfY - offY) / HIGH) + 1; row++) {
      const floor = offY + row * HIGH;
      const top = floor + 0.72 - HIGH;
      if (top > halfY || floor + 0.72 < -halfY) continue;
      // Tiles on the wall, a plain band and a frieze
      const cell = mix(0.96, 0.56, ornament);
      pen.at(offX, floor, 1, (wall) => {
        wall.clip((c) => c.rect(-halfX - offX - 1, 0.72 - HIGH, halfX * 2 + 2, HIGH - 0.72), () => {
          drawStarTiles(wall, -halfX - offX - 1, 0.72 - HIGH, halfX - offX + 1, 0, cell, { joint: plaster, stars: [tile(0.7, row), tile(0.35, row + 1), tile(0.7, row), tile(0.35, row + 2)], cross: night ? tile(0, row + 3) : lerpColor(plaster, tile(0.2, row + 3), 0.6) }, ornament > 0.4 && fine);
        });
        const band = night ? tile(0.6, row + 2) : toned(look, colors[wrap(row + 2 + Math.floor(firstHue * 7), colors.length)], single ? 0.3 : 0.38);
        wall.flat(band, -halfX - offX - 1, 0.72 - HIGH, halfX * 2 + 2, 0.5);
        for (let i = Math.floor((-halfX - offX) / 0.44) - 1; i * 0.44 < halfX - offX + 1; i++) {
          const x = i * 0.44;
          if (ornament > 0.35) wall.form(i % 2 ? things.gold : things.paper, (c) => starPath(c, x, 0.97 - HIGH, 0.16), 0.01);
          wall.form(band, (c) => { // Battlements that hang down
            c.moveTo(x - 0.16, 1.2 - HIGH);
            c.lineTo(x, 1.42 - HIGH);
            c.lineTo(x + 0.16, 1.2 - HIGH);
            c.closePath();
          }, 0);
        }
        for (const y of [0.72 - HIGH, 1.18 - HIGH]) wall.flat(things.gold, -halfX - offX - 1, y, halfX * 2 + 2, 0.05);
      });

      const cols: number[] = [];
      for (let col = Math.floor((-halfX - offX) / WIDE) - 1; (col - 0.5) * WIDE + offX < halfX + 0.4; col++) cols.push(col);
      for (const col of cols) {
        const x = offX + col * WIDE;
        const place = cellAt(row, col);
        const [hourRoll, roll, stoneRoll, mirror] = rolls(place, 4);
        const wears = [0, 1, 2, 3].map((k) => robed(outfitOf(look, forkRand(place), ink), look, robes, k + Math.floor(roll * 6)));
        const draw = order[wrap(col + wrap(row, 2) * 3 + Math.floor(row / 2), order.length)];
        const hue = colors[wrap(col + row + 1 + Math.floor(firstHue * 7), colors.length)];
        // The niche is dark, so that the gold shines
        const half = 2.36;
        const spring = -2.45;
        const depth = toned(look, lerpColor(near(look, 225, 0.2), hue, single ? 0.1 : 0.4), night ? 0.07 : single ? 0.14 : 0.17);
        const opening = (c: Ctx) => archPath(c, x, floor, half, floor + spring, 1.04);
        // Wedge stones around the arch
        const stone = night ? light(look, bg, 0.55) : things.paper;
        const second = toned(look, stoneRoll < 0.5 ? things.red : hue, night ? 0.42 : single ? 0.4 : 0.44);
        pen.stroke(deep(look, second, 0.6), 1.0, opening);
        pen.stroke(stone, 0.94, opening);
        ctx.save();
        ctx.setLineDash([0.36, 0.36]);
        ctx.lineCap = 'butt';
        ctx.beginPath();
        opening(ctx);
        ctx.lineWidth = 0.94;
        ctx.strokeStyle = second;
        ctx.stroke();
        ctx.restore();
        pen.form(depth, opening, 0.09, things.gold);
        pen.clip(opening, () => {
          const glow = ctx.createRadialGradient(x, floor - 2.2, 0.2, x, floor - 2.2, 3.2);
          glow.addColorStop(0, withAlpha(near(look, 45, 0.76), night ? 0.26 : 0.34));
          glow.addColorStop(1, withAlpha(near(look, 45, 0.76), 0));
          pen.flat(glow, x - 3, floor - 6, 6, 6);
          if (ornament > 0.5 && fine) pen.stroke(light(look, depth, 0.14), 0.025, (c) => {
            for (let j = 0; j < 8; j++) for (let i = -4; i <= 4; i++) starPath(c, x + (i + (j % 2) * 0.5) * 0.76, floor - 0.2 - j * 0.74, 0.3);
          });
          // Wheels and a water pipe on the wall behind
          const shade = lerpColor(depth, things.gold, night ? 0.3 : 0.36);
          const side = roll < 0.5 ? -1 : 1;
          const wheels: readonly (readonly [number, number, number])[] = [[-1.5, -4.0, 0.62], [-0.62, -4.42, 0.42], [1.45, -4.12, 0.52], [0.16, -4.62, 0.3], [-1.98, -3.12, 0.4], [2.02, -3.4, 0.32], [0.82, -4.5, 0.3]];
          wheels.forEach(([dx, dy, r], i) => {
            if (i < mechanism * wheels.length - 0.4) drawGear(pen, i % 2 ? deep(look, shade, 0.16) : shade, x + dx * side, floor + dy, r, roll * 3 + i);
          });
          pen.flat(deep(look, depth, 0.4), x - 3, floor - 0.08, 6, 0.1);
        });
        const work: Work = { busy: mechanism, ornament, hours: 1 + Math.floor(hourRoll * 6.99), roll };
        pen.disc(withAlpha(ink, 0.4), x, floor - 0.02, 2.1, 0.09);
        pen.at(x, floor - 0.02, 1.03, (clock) => draw(clock, things, (k) => wears[k], work), 0, mirror < 0.3, 0.022);
      }
      // Twin columns between the arches
      for (const col of cols) {
        const x = offX + (col + 0.5) * WIDE;
        for (const dx of [-0.24, 0.24]) drawColumn(pen, night ? light(look, bg, 0.5) : lerpColor(things.paper, near(look, 350, 0.76), single ? 0 : 0.3), things.gold, x + dx, floor + 0.12 - 2.9, floor + 0.12, 0.27);
        pen.box(things.gold, x - 0.58, floor + 0.12 - 3.12, 1.16, 0.2, 0.03);
      }

      // The floor with a channel of water
      const paving = night ? light(look, bg, 0.24) : lerpColor(bg, near(look, 30, 0.76), single ? 0.2 : 0.5);
      pen.flat(paving, -halfX - 1, floor + 0.02, halfX * 2 + 2, 0.7);
      pen.flat(light(look, paving, 0.4), -halfX - 1, floor + 0.02, halfX * 2 + 2, 0.045);
      for (let i = Math.floor((-halfX - offX) / 0.7) - 1; i * 0.7 + offX < halfX + 1; i++) pen.line(deep(look, paving, 0.18), 0.02, [offX + i * 0.7 + 0.1, floor + 0.05], [offX + i * 0.7 - 0.12, floor + 0.44]);
      pen.flat(things.water, -halfX - 1, floor + 0.44, halfX * 2 + 2, 0.2);
      pen.stroke(things.foam, 0.028, (c) => {
        for (let i = Math.floor((-halfX - offX) / 0.9) - 1; i * 0.9 + offX < halfX + 1; i++) {
          c.moveTo(offX + i * 0.9, floor + 0.54);
          c.quadraticCurveTo(offX + i * 0.9 + 0.2, floor + 0.5, offX + i * 0.9 + 0.44, floor + 0.55);
        }
      });
      pen.flat(deep(look, paving, 0.3), -halfX - 1, floor + 0.64, halfX * 2 + 2, 0.1);

      for (const col of cols) {
        // Keepers and cats in front of the columns
        const x = offX + (col + 0.5) * WIDE;
        const place = cellAt(row, col, 1);
        const [what, furRoll, there, lean] = rolls(place, 4);
        const wear = robed(outfitOf(look, forkRand(place), paving), look, robes, Math.floor(what * 17));
        const y = floor + 0.32;
        const fur = distinct(paving, [pick([ink, things.gold, things.paper], furRoll), ink, pale], 100);
        const mark = distinct(fur, [ink, things.gold, pale], 90);
        const job = Math.floor(what * 4);
        const catSide = job === 0 ? 1 : lean < 0.5 ? -1 : 1;
        if (there < 0.35 + mechanism * 0.65) {
          pen.disc(withAlpha(ink, 0.3), x, y, 0.3, 0.05);
          if (job === 0) { // Up the ladder with the oil can
            const wood = things.wood;
            for (const dx of [-0.17, 0.17]) pen.limb(wood, [[x + dx - 0.5, y], [x + dx - 0.12, y - 2.5]], [0.04, 0.035]);
            for (let i = 1; i < 9; i++) pen.line(wood, 0.05, [x - 0.67 + i * 0.042, y - i * 0.27], [x - 0.33 + i * 0.042, y - i * 0.27]);
            pen.at(x - 0.3, y - 1.08, 1, (man) => drawPerson(man, wear, { hip: [-0.02, -0.45], neck: [0.04, -0.77], hands: [[0.12, -0.92], [0.42, -0.82]], feet: [[-0.06, 0], [0.08, -0.06]] }, (p) => oilCan(p, things, 0.46, -0.84)));
          } else if (job === 1) pen.at(x, y, 1, (man) => drawPerson(man, wear, { hip: [0, -0.45], neck: [0.04, -0.77], hands: [[0.16, -0.5], [0.4, -0.72]], feet: [[-0.1, 0], [0.1, 0]] }, (p) => oilCan(p, things, 0.44, -0.74)), 0, lean < 0.5);
          else if (job === 2) pen.at(x, y, 1, (man) => drawPerson(man, wear, { hip: [0, -0.45], neck: [0, -0.77], hands: [[0.04, -1.08], [0.16, -1.02]], feet: [[-0.1, 0], [0.1, 0]], arms: [-1, 1] }, (p) => { // Water on the head
            p.blob(things.red, [[-0.1, -1.44], [0.12, -1.44], [0.08, -1.34], [0.24, -1.2], [0.12, -1.02], [-0.1, -1.02], [-0.22, -1.2], [-0.06, -1.34]]);
            p.curve(things.paper, 0.03, [[-0.2, -1.22], [0, -1.16], [0.22, -1.22]]);
          }), 0, lean < 0.5);
          else pen.at(x, y, 1, (man) => { // Counts the balls
            drawPerson(man, wear, { hip: [0, -0.45], neck: [0.05, -0.76], hands: [[0.3, -0.62], [0.28, -0.56]], feet: [[-0.1, 0], [0.1, 0]], nod: 0.24 }, (p) => {
              p.box(things.wood, 0.12, -0.6, 0.4, 0.09, 0.02);
              for (const dx of [0.18, 0.32, 0.46]) p.ball(things.silver, dx, -0.66, 0.07);
            });
          }, 0, lean < 0.5);
        }
        // The cat waits for the ball
        pen.at(x + catSide * (job === 0 ? 0.62 : 0.86), y + 0.04, 0.62, (cat) => {
          drawCat(cat, fur, mark, furRoll * 7 % 1 < 0.45 ? 'reach' : furRoll * 7 % 1 < 0.8 ? 'sit' : 'sleep');
          if (furRoll * 7 % 1 < 0.45) cat.ball(things.silver, 0.5, -1.42, 0.13);
          else cat.ball(things.silver, 0.72, -0.14, 0.13);
        }, 0, catSide < 0);
      }
    }
    ctx.restore();
  },
};

function oilCan(pen: Pen, things: Things, x: number, y: number) {
  pen.poly(things.gold, [[x - 0.1, y - 0.02], [x + 0.1, y - 0.02], [x + 0.14, y + 0.16], [x - 0.14, y + 0.16]]);
  pen.limb(things.gold, [[x + 0.06, y + 0.02], [x + 0.2, y - 0.1], [x + 0.38, y - 0.12]], [0.03, 0.022, 0.014]);
  pen.disc(things.bronze, x + 0.42, y - 0.02, 0.025, 0.04);
}
