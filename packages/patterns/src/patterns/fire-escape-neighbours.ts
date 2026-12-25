import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'stairSize', label: 'Stair Size', min: 0.85, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'zigzag', label: 'Zigzag (steep to wide flights)', min: 0.2, max: 1, step: 0.05, defaultValue: 0.5 },
  { type: 'slider', key: 'neighbours', label: 'Neighbours', min: 0.3, max: 1, step: 0.05, defaultValue: 0.85 },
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

/** A pigeon, a sparrow or a gull: about one unit long */
function drawBird(pen: Pen, body: string, wing: string, beak: string, pecks = false) {
  const { look } = pen;
  for (const x of [-0.04, 0.1]) pen.line(beak, 0.035, [x, -0.18], [x + 0.02, 0]);
  pen.blob(body, [[-0.72, -0.32], [-0.3, -0.52], [0.1, -0.6], [0.34, -0.5], [0.36, -0.28], [0.1, -0.13], [-0.26, -0.16]]);
  const [hx, hy] = pecks ? [0.5, -0.2] : [0.32, -0.7];
  pen.limb(body, [[0.2, -0.42], [hx, hy]], [0.17, 0.14]);
  pen.facet(beak, [hx + 0.1, hy - 0.07], [hx + (pecks ? 0.22 : 0.32), hy + (pecks ? 0.16 : 0.02)], [hx + 0.08, hy + 0.08]);
  pen.disc(look.ink, hx + 0.04, hy - 0.03, 0.032);
  pen.blob(wing, [[-0.62, -0.3], [-0.2, -0.5], [0.16, -0.44], [0.08, -0.26], [-0.24, -0.22]]);
}

// ── The house fronts ─────────

/** Sizes of a house in drawing units: a neighbour is one unit tall */
const WIDE = 5.8;
const FLOOR = 2;
const STOREYS = 4;
const ROOF = 2.3;
const STREET = 0.95;
const ROW = FLOOR * (STOREYS + 0.62) + ROOF + STREET;
const EDGE = 0.22;

interface Tones {
  wall: string;
  joint: string;
  odd: string;
  stone: string;
  iron: string;
  frame: string;
  cloth: string;
  glass: string;
  lit: string;
}

function drawBricks(pen: Pen, { wall, joint, odd }: Tones, x: number, y: number, w: number, h: number, roll: number) {
  pen.flat(wall, x, y, w, h);
  const [bw, bh] = [0.4, 0.145];
  const rows = Math.ceil(h / bh);
  if (pen.pixel > 15) pen.form(odd, (c) => {
    for (let j = 0; j < rows; j++) for (let i = 0; i < Math.ceil(w / bw); i++) {
      if ((i * 0.618 + j * 0.4142 + roll * 7 + i * j * 0.137) % 1 > 0.13) continue;
      const left = Math.max(x, x + (i - (j % 2) * 0.5) * bw);
      c.rect(left, y + j * bh, Math.min(x + w, left + bw) - left, bh);
    }
  }, 0);
  if (pen.pixel > 24) pen.stroke(joint, 0.014, (c) => {
    for (let j = 0; j <= rows; j++) {
      c.moveTo(x, y + j * bh);
      c.lineTo(x + w, y + j * bh);
      for (let i = 0; i <= w / bw; i++) {
        const at = x + (i + (j % 2) * 0.5) * bw;
        if (at > x + w || j === rows) continue;
        c.moveTo(at, y + j * bh);
        c.lineTo(at, y + (j + 1) * bh);
      }
    }
  });
}

/** What can be seen behind the glass, one unit wide and 1.3 high */
function drawInside(pen: Pen, tones: Tones, view: number) {
  const { look } = pen;
  const { cloth, lit } = tones;
  const what = Math.floor(view * 7);
  if (what === 0) for (const side of [-1, 1]) pen.form(cloth, (c) => {
    c.moveTo(side * 0.5, -1.3);
    c.lineTo(side * 0.06, -1.3);
    c.quadraticCurveTo(side * 0.12, -0.6, side * 0.4, -0.52);
    c.lineTo(side * 0.36, 0);
    c.lineTo(side * 0.5, 0);
    c.closePath();
  });
  else if (what === 1) {
    pen.flat(cloth, -0.5, -1.3, 1, 0.62);
    for (const y of [-1.14, -0.98, -0.82]) pen.line(deep(look, cloth, 0.2), 0.02, [-0.5, y], [0.5, y]);
    pen.line(deep(look, cloth, 0.4), 0.05, [-0.5, -0.68], [0.5, -0.68]);
  } else if (what === 2) {
    pen.limb(tones.frame, [[0.12, 0], [0.12, -0.3]], [0.03, 0.03]);
    pen.poly(lit, [[-0.18, -0.3], [0.42, -0.3], [0.28, -0.72], [-0.04, -0.72]]);
  } else if (what === 3) {
    const leaf = near(look, 140, look.night ? 0.56 : 0.4);
    for (const [x, y] of [[-0.34, -0.62], [-0.16, -0.86], [0.08, -0.9], [0.3, -0.66]] as const) pen.limb(leaf, [[0, -0.2], [x * 0.6, y * 0.8], [x, y]], [0.03, 0.09, 0.02]);
    pen.poly(cloth, [[-0.18, -0.26], [0.18, -0.26], [0.12, 0], [-0.12, 0]]);
  } else if (what === 4) pen.at(0.04, 0, 0.82, (cat) => drawCat(cat, look.ink, lit, 'sit'));
  else if (what === 5) {
    // Somebody looks out
    pen.form(cloth, (c) => {
      c.moveTo(-0.2, 0);
      c.bezierCurveTo(-0.22, -0.5, -0.14, -0.56, 0, -0.56);
      c.bezierCurveTo(0.14, -0.56, 0.22, -0.5, 0.2, 0);
    });
    pen.at(0, -0.7, 0.135, (head) => drawHead(head, { skin: pick(look.skins, view * 7 - 5), hair: pick(look.hairs, (view * 31) % 1), top: cloth, low: cloth, shoe: cloth, hat: lit, trim: look.pale, style: Math.floor((view * 77) % 7), cap: 'none', dress: 'trousers', striped: false }, 'wow'));
  }
}

function drawPane(pen: Pen, tones: Tones, kind: number, view: number) {
  const { look } = pen;
  const { stone, frame, glass, lit, cloth } = tones;
  const [w, h] = [0.86, 1.22];
  const bright = (view * 13) % 1 < (look.night ? 0.62 : 0.24);
  const opening = (c: Ctx) => {
    if (kind === 1) {
      c.moveTo(-w / 2, 0);
      c.lineTo(-w / 2, -h + 0.3);
      c.bezierCurveTo(-w / 2, -h - 0.14, w / 2, -h - 0.14, w / 2, -h + 0.3);
      c.lineTo(w / 2, 0);
      c.closePath();
    } else if (kind === 3) c.ellipse(0, -h * 0.52, 0.52, 0.52, 0, 0, TAU);
    else c.rect(-w / 2, -h, w, h);
  };
  // Surrounds: lintel, arch, shutters, a round frame or a small roof
  if (kind === 0) pen.poly(stone, [[-0.52, -h], [-0.62, -h - 0.24], [0.62, -h - 0.24], [0.52, -h]]);
  if (kind === 1) {
    pen.stroke(deep(look, stone, 0.5), 0.27, opening);
    pen.stroke(stone, 0.22, opening);
    pen.poly(stone, [[-0.08, -h + 0.04], [-0.12, -h - 0.26], [0.12, -h - 0.26], [0.08, -h + 0.04]]);
  }
  if (kind === 2) for (const side of [-1, 1]) {
    pen.box(cloth, side * 0.68 - 0.2, -h - 0.02, 0.4, h + 0.04, 0.02);
    for (let y = -h + 0.12; y < -0.1; y += 0.15) pen.line(deep(look, cloth, 0.35), 0.022, [side * 0.68 - 0.13, y], [side * 0.68 + 0.13, y]);
  }
  if (kind === 3) {
    pen.ball(stone, 0, -h * 0.52, 0.68);
    for (let i = 0; i < 8; i++) pen.line(deep(look, stone, 0.35), 0.02, [Math.cos(i * 0.785) * 0.54, -h * 0.52 + Math.sin(i * 0.785) * 0.54], [Math.cos(i * 0.785) * 0.66, -h * 0.52 + Math.sin(i * 0.785) * 0.66]);
  }
  if (kind === 4) pen.poly(cloth, [[-0.66, -h + 0.1], [-0.5, -h - 0.26], [0.5, -h - 0.26], [0.66, -h + 0.1]]);
  pen.form(bright ? lit : glass, opening);
  pen.clip(opening, () => {
    if (!bright) for (const x of [-0.2, 0.22]) pen.facet(light(look, glass, 0.28), [x - 0.12, 0], [x + 0.06, 0], [x + 0.5, -h - 0.1], [x + 0.32, -h - 0.1]);
    pen.at(0, kind === 3 ? -0.14 : 0, kind === 3 ? 0.86 : 0.9, (room) => drawInside(room, tones, view));
  });
  pen.stroke(frame, 0.06, opening);
  if (kind === 3) {
    pen.line(frame, 0.045, [-0.5, -h * 0.52], [0.5, -h * 0.52]);
    pen.line(frame, 0.045, [0, -h * 0.52 - 0.5], [0, -h * 0.52 + 0.5]);
    return;
  }
  pen.line(frame, 0.055, [-w / 2, -h * 0.5], [w / 2, -h * 0.5]);
  if (kind === 1 || kind === 4) pen.line(frame, 0.04, [0, 0], [0, -h]);
  pen.box(stone, -0.58, 0, 1.16, 0.1, 0.02);
  if (kind === 4 && pen.pixel > 24) {
    // Flower box
    pen.box(cloth, -0.5, -0.16, 1, 0.2, 0.03);
    for (let i = 0; i < 6; i++) pen.ball(i % 2 ? near(look, 350, 0.6) : near(look, 45, 0.75), -0.42 + i * 0.168, -0.22 - (i % 3) * 0.04, 0.085, 0.085, 0, 0.012);
  }
}

function drawRoof(pen: Pen, tones: Tones, kind: number, roll: number) {
  const { look } = pen;
  const { stone, cloth, wall, iron } = tones;
  const cornice = () => {
    pen.box(stone, -0.02, -0.34, WIDE + 0.04, 0.2, 0.03);
    pen.flat(deep(look, stone, 0.25), 0.02, -0.14, WIDE - 0.04, 0.12);
    for (let i = 0; i < 9; i++) pen.box(stone, 0.18 + i * 0.6, -0.15, 0.2, 0.24, [0, 0, 0.09, 0.09], 0.014);
  };
  if (kind === 0 || kind === 3) {
    // Water tank on legs
    const x = kind ? 1.5 : 3.7;
    for (const dx of [-0.5, -0.17, 0.17, 0.5]) pen.line(iron, 0.05, [x + dx, -0.3], [x + dx * 0.92, -0.9]);
    pen.line(iron, 0.035, [x - 0.5, -0.36], [x + 0.17, -0.86]);
    pen.line(iron, 0.035, [x + 0.5, -0.36], [x - 0.17, -0.86]);
    const wood = near(look, 28, look.night ? 0.42 : 0.5);
    pen.box(wood, x - 0.6, -1.84, 1.2, 0.98, 0.02);
    pen.flat(withAlpha(look.ink, 0.22), x + 0.2, -1.84, 0.4, 0.98);
    for (const dx of [-0.4, -0.2, 0, 0.2, 0.4]) pen.line(deep(look, wood, 0.35), 0.02, [x + dx, -1.82], [x + dx, -0.88]);
    for (const y of [-1.62, -1.32, -1.04]) pen.line(iron, 0.035, [x - 0.6, y], [x + 0.6, y]);
    pen.poly(cloth, [[x - 0.7, -1.82], [x, -2.26], [x + 0.7, -1.82]]);
  }
  if (kind === 1) {
    // Steep roof with dormers and a chimney
    pen.box(wall, 4.3, -2.0, 0.5, 1, 0.02);
    for (const x of [4.42, 4.66]) pen.box(near(look, 15, 0.5), x - 0.08, -2.2, 0.16, 0.24, 0.02);
    pen.poly(cloth, [[0, -0.3], [0.5, -1.5], [WIDE - 0.5, -1.5], [WIDE, -0.3]]);
    if (pen.pixel > 24) pen.stroke(deep(look, cloth, 0.25), 0.025, (c) => {
      for (let row = 0; row < 5; row++) for (let i = 0; i < 17; i++) {
        const y = -0.36 - row * 0.23;
        const x = 0.16 + (i + (row % 2) * 0.5) * 0.31;
        const inset = ((-y - 0.3) / 1.2) * 0.5 + 0.1;
        if (x < inset || x + 0.31 > WIDE - inset) continue;
        c.moveTo(x, y - 0.16);
        c.quadraticCurveTo(x + 0.155, y + 0.06, x + 0.31, y - 0.16);
      }
    });
    for (const x of [1.35, 2.7, 4.05]) {
      pen.box(stone, x - 0.34, -1.12, 0.68, 0.8, 0.02);
      pen.poly(wall, [[x - 0.46, -1.08], [x, -1.5], [x + 0.46, -1.08]]);
      pen.box((x * 3 + roll) % 1 < 0.5 ? tones.lit : tones.glass, x - 0.22, -1.0, 0.44, 0.62, 0.02);
      pen.line(tones.frame, 0.035, [x, -1.0], [x, -0.38]);
      pen.line(tones.frame, 0.035, [x - 0.22, -0.7], [x + 0.22, -0.7]);
    }
  }
  if (kind === 2) {
    // Stepped gable
    const steps = 4;
    const outline: Dot[] = [];
    for (let i = 0; i <= steps; i++) outline.push([0.5 + i * 0.44, -0.3 - i * 0.4], [0.5 + i * 0.44, -0.7 - i * 0.4]);
    const mirrored = [...outline].reverse().map(([x, y]): Dot => [WIDE - x, y]);
    pen.poly(wall, [...outline, ...mirrored]);
    for (let i = 0; i <= steps; i++) for (const side of [0, 1]) if (i < steps) pen.box(stone, side ? WIDE - 0.5 - (i + 1) * 0.44 : 0.46 + i * 0.44, -0.76 - i * 0.4, 0.48, 0.1, 0.02);
    pen.box(stone, WIDE / 2 - 0.52, -2.36, 1.04, 0.1, 0.02);
    pen.at(WIDE / 2, -0.62, 0.84, (pane) => drawPane(pane, tones, 3, roll));
  }
  cornice();
}

// ── The iron stairs ─────────

/** A flight from a to b: two beams, treads and a handrail */
function drawFlight(pen: Pen, iron: string, step: string, a: Dot, b: Dot, front: boolean) {
  const count = 9;
  const up = 0.62;
  if (!front) {
    for (let i = 1; i < count; i++) {
      const [x, y] = between(a, b, i / count);
      pen.line(step, 0.075, [x - 0.17, y], [x + 0.17, y]);
    }
    for (const dy of [-0.05, 0.12]) pen.line(iron, 0.095, [a[0], a[1] + dy], [b[0], b[1] + dy]);
    return;
  }
  for (let i = 0; i <= count; i += 1.5) {
    const [x, y] = between(a, b, i / count);
    pen.line(iron, 0.026, [x, y], [x, y - up]);
  }
  pen.line(iron, 0.062, [a[0], a[1] - up], [b[0], b[1] - up]);
}

function drawLanding(pen: Pen, iron: string, step: string, from: number, to: number, front: boolean, wallSide: number) {
  const { look } = pen;
  if (!front) {
    // Brackets, then the grating seen a little from above
    for (const x of [from + 0.16, to - 0.16]) {
      pen.line(iron, 0.05, [x, 0.06], [x, 0.5]);
      pen.curve(iron, 0.05, [[x, 0.5], [x + wallSide * 0.22, 0.34], [x + wallSide * 0.3, 0.08]]);
    }
    pen.flat(step, from, -0.16, to - from, 0.18);
    if (pen.pixel > 24) pen.stroke(deep(look, step, 0.4), 0.018, (c) => {
      for (let x = from + 0.1; x < to; x += 0.13) {
        c.moveTo(x, -0.16);
        c.lineTo(x - 0.04, 0.02);
      }
      c.moveTo(from, -0.07);
      c.lineTo(to, -0.07);
    });
    pen.line(iron, 0.03, [from, -0.66], [to, -0.66]);
    return;
  }
  pen.box(iron, from - 0.04, 0, to - from + 0.08, 0.12, 0.02, 0);
  for (let x = from; x <= to + 0.001; x += (to - from) / 7) pen.line(iron, 0.024, [x, 0], [x, -0.52]);
  pen.line(iron, 0.06, [from - 0.02, -0.52], [to + 0.02, -0.52]);
  for (const x of [from, to]) pen.disc(iron, x, -0.56, 0.06);
}

// ── What goes on outside ─────────

interface Things {
  wood: string;
  metal: string;
  brass: string;
  leaf: string;
  red: string;
  paper: string;
  cloth: string;
  cloth2: string;
}
type Dress = (k: number) => Outfit;
type Scene = (pen: Pen, dress: Dress, things: Things, roll: number) => void;

const notes = (pen: Pen, color: string, spots: readonly Dot[]) => spots.forEach(([x, y], i) => {
  pen.ball(color, x, y, 0.06, 0.045, -0.4, 0);
  pen.line(color, 0.026, [x + 0.052, y - 0.02], [x + 0.052, y - 0.24]);
  if (i % 2) pen.line(color, 0.045, [x + 0.052, y - 0.24], [x + 0.15, y - 0.18]);
});

const stool = (pen: Pen, color: string, x: number, high = 0.32, wide = 0.3) => {
  for (const side of [-1, 1]) pen.line(deep(pen.look, color, 0.3), 0.045, [x + side * wide * 0.34, -high], [x + side * wide * 0.46, 0]);
  pen.box(color, x - wide / 2, -high - 0.05, wide, 0.07, 0.02);
};

const pot = (pen: Pen, color: string, x: number, wide = 0.34, high = 0.28) => {
  pen.poly(color, [[x - wide * 0.42, -high], [x + wide * 0.42, -high], [x + wide * 0.32, 0], [x - wide * 0.32, 0]]);
  pen.box(color, x - wide / 2, -high - 0.05, wide, 0.09, 0.02);
};

const tomato = (pen: Pen, { leaf, red, wood, cloth }: Things, x: number, high: number) => {
  pen.line(wood, 0.03, [x, -0.2], [x, -high - 0.1]);
  for (let i = 0; i < 6; i++) {
    const y = -0.36 - (i / 6) * (high - 0.36);
    const side = i % 2 ? 1 : -1;
    pen.limb(leaf, [[x, y], [x + side * 0.12, y - 0.07], [x + side * 0.22, y - 0.02]], [0.02, 0.06, 0.015], 0.016);
  }
  for (const [dx, t] of [[-0.09, 0.35], [0.1, 0.5], [-0.07, 0.68], [0.09, 0.84]] as const) pen.ball(red, x + dx, -0.3 - (high - 0.36) * t, 0.07, 0.065, 0, 0.018);
  pot(pen, cloth, x);
};

const SIT: Pose = { hip: [-0.1, -0.44], neck: [-0.08, -0.77], hands: [[0.2, -0.52], [0.16, -0.5]], feet: [[0.14, 0], [0.22, 0]] };
const seated = (hands: Pose['hands'], more: Partial<Pose> = {}): Pose => ({ ...SIT, hands, ...more });
const standing = (hands: Pose['hands'], more: Partial<Pose> = {}): Pose => ({ hip: [0, -0.45], neck: [0.01, -0.77], hands, feet: [[-0.09, 0], [0.09, 0]], ...more });

/** On a landing: about 1.5 units wide, the wall side is on the left */
const LANDING_SCENES: readonly Scene[] = [
  (pen, dress, things) => { // Waters the tomatoes
    tomato(pen, things, 0.36, 1.05);
    tomato(pen, things, 0.7, 0.8);
    pen.at(-0.3, 0, 1, (body) => drawPerson(body, dress(0), standing([[0.24, -0.62], [0.3, -0.68]]), (p) => {
      p.box(things.metal, 0.22, -0.76, 0.2, 0.2, 0.03);
      p.limb(things.metal, [[0.4, -0.62], [0.54, -0.74]], [0.03, 0.02]);
      p.arc(things.metal, 0.03, 0.3, -0.78, 0.08, Math.PI, TAU);
      for (const x of [0.56, 0.62, 0.68]) p.line(near(p.look, 205, 0.65), 0.02, [x, -0.7], [x + 0.04, -0.56]);
    }));
  },
  (pen, dress, things) => { // Trumpet solo
    pen.at(-0.2, 0, 1, (body) => drawPerson(body, dress(0), standing([[0.3, -0.92], [0.26, -0.9]], { neck: [-0.03, -0.77], nod: -0.22, mood: 'blow', arms: [1, 1] }), (p) => {
      p.line(deep(p.look, things.brass, 0.5), 0.06, [0.1, -0.9], [0.52, -1.02]);
      p.line(things.brass, 0.04, [0.1, -0.9], [0.52, -1.02]);
      p.stroke(things.brass, 0.034, (c) => c.ellipse(0.3, -0.9, 0.12, 0.05, -0.28, 0, TAU));
      p.poly(things.brass, [[0.48, -1.04], [0.66, -1.18], [0.7, -0.94], [0.5, -0.98]]);
    }));
    notes(pen, things.paper, [[0.56, -1.3], [0.78, -1.12], [0.36, -1.44]]);
  },
  (pen, dress, things) => { // Chess
    stool(pen, things.wood, -0.52, 0.36);
    stool(pen, things.wood, 0.56, 0.36);
    pen.at(-0.42, 0, 0.96, (body) => drawPerson(body, dress(0), seated([[0.3, -0.62], [0.12, -0.72]], { neck: [-0.02, -0.76], nod: 0.24, arms: [1, 1] })));
    pen.at(0.46, 0, 0.96, (body) => drawPerson(body, dress(1), seated([[0.1, -0.56], [0.26, -0.66]], { nod: 0.12, mood: 'wow' })), 0, true);
    pen.line(things.wood, 0.06, [0.02, -0.5], [0.02, 0]);
    pen.box(things.wood, -0.24, -0.56, 0.52, 0.07, 0.01);
    for (let i = 0; i < 6; i++) pen.flat(i % 2 ? pen.look.ink : pen.look.pale, -0.22 + i * 0.08, -0.6, 0.08, 0.045);
    for (const [x, tall, dark] of [[-0.17, 0.13, 0], [-0.04, 0.09, 1], [0.08, 0.16, 0], [0.2, 0.1, 1]] as const) {
      const color = dark ? pen.look.ink : pen.look.pale;
      pen.poly(color, [[x - 0.035, -0.6], [x, -0.6 - tall], [x + 0.035, -0.6]], 0.014);
      pen.ball(color, x, -0.6 - tall, 0.03, 0.03, 0, 0.014);
    }
  },
  (pen, dress, things) => { // Armchair, book and lamp
    pen.line(things.metal, 0.04, [-0.62, 0], [-0.62, -1.2]);
    pen.facet(withAlpha(things.brass, 0.3), [-0.8, -1.14], [-0.44, -1.14], [0.3, -0.3], [-0.9, -0.3]);
    pen.poly(things.brass, [[-0.86, -1.1], [-0.38, -1.1], [-0.5, -1.4], [-0.74, -1.4]]);
    pen.box(things.cloth, -0.46, -1.0, 0.34, 0.94, [0.14, 0.1, 0.02, 0.02]);
    pen.box(things.cloth, -0.44, -0.4, 0.74, 0.34, 0.06);
    pen.at(-0.02, 0, 1, (body) => drawPerson(body, dress(0), seated([[0.22, -0.66], [0.2, -0.62]], { hip: [-0.1, -0.42], feet: [[0.3, -0.02], [0.4, -0.02]], nod: 0.2 }), (p) => {
      p.poly(things.red, [[0.16, -0.62], [0.12, -0.84], [0.3, -0.86], [0.32, -0.64]]);
      p.poly(things.paper, [[0.18, -0.64], [0.14, -0.82], [0.24, -0.84], [0.26, -0.66]], 0.012);
    }));
    pen.box(light(pen.look, things.cloth, 0.16), -0.38, -0.56, 0.5, 0.17, 0.08);
  },
  (pen, dress, things) => { // Bath with bubbles
    const wear = dress(0);
    pen.at(-0.3, -0.08, 1, (body) => drawPerson(body, { ...wear, top: wear.skin, cap: 'bobble' }, { hip: [-0.02, -0.3], neck: [-0.06, -0.66], hands: [[0.24, -0.78], [-0.3, -0.5]], feet: [[0.3, -0.1], [0.34, -0.1]], arms: [1, -1], mood: 'sing' }, (p) => {
      p.line(things.wood, 0.04, [0.18, -0.72], [0.34, -0.96]);
      p.box(things.paper, 0.28, -1.06, 0.14, 0.12, 0.03);
    }));
    for (const x of [-0.46, 0.5]) pen.ball(things.brass, x, -0.04, 0.07);
    pen.form(things.paper, (c) => {
      c.moveTo(-0.8, -0.56);
      c.bezierCurveTo(-0.72, 0.06, -0.5, -0.04, 0, -0.04);
      c.bezierCurveTo(0.5, -0.04, 0.72, 0.06, 0.8, -0.62);
      c.closePath();
    });
    pen.box(things.paper, -0.88, -0.62, 1.74, 0.1, 0.05);
    const foam = light(pen.look, near(pen.look, 200, 0.8), 0.6);
    for (const [x, y, r] of [[-0.6, -0.66, 0.12], [-0.02, -0.68, 0.14], [0.22, -0.72, 0.16], [0.46, -0.68, 0.13], [0.64, -0.66, 0.1], [0.5, -1.02, 0.07], [0.3, -1.16, 0.05], [0.68, -1.24, 0.06]] as const) pen.ball(foam, x, y, r, r, 0, 0.018);
  },
  (pen, dress, things) => { // Knits a scarf that never ends
    stool(pen, things.wood, -0.34, 0.38, 0.4);
    for (let i = 0; i < 9; i++) pen.box(i % 2 ? things.red : things.paper, 0.18 + Math.sin(i * 0.6) * 0.025, -0.52 + i * 0.24, 0.28, 0.25, 0.01, 0.014);
    for (const x of [0.22, 0.32, 0.42]) pen.line(things.red, 0.03, [x + Math.sin(5.2) * 0.025, 1.62], [x + Math.sin(5.2) * 0.025, 1.76]);
    pen.at(-0.24, 0, 1, (body) => drawPerson(body, { ...dress(0), style: 2, cap: 'none' }, seated([[0.24, -0.6], [0.2, -0.58]], { hip: [-0.1, -0.45], nod: 0.2 }), (p) => {
      p.line(things.metal, 0.03, [0.1, -0.52], [0.42, -0.72]);
      p.line(things.metal, 0.03, [0.14, -0.72], [0.46, -0.52]);
      p.box(things.red, 0.2, -0.62, 0.26, 0.14, 0.03);
    }));
    pen.ball(things.red, 0.66, -0.11, 0.13);
    for (const a of [0.2, 0.9, 1.6]) pen.arc(deep(pen.look, things.red, 0.35), 0.018, 0.66, -0.11, 0.1, a, a + 1.4);
  },
  (pen, dress, things) => { // Looks at the stars through a telescope
    for (const x of [0.12, 0.36, 0.6]) pen.line(things.wood, 0.045, [0.36, -0.72], [x, 0]);
    pen.at(-0.28, 0, 1, (body) => drawPerson(body, dress(0), standing([[0.3, -0.72], [0.2, -0.62]], { hip: [-0.1, -0.44], neck: [0.04, -0.74], nod: 0.06, mood: 'wow' })));
    pen.at(0.36, -0.78, 1, (tube) => {
      tube.box(things.brass, -0.42, -0.07, 0.3, 0.14, 0.02);
      tube.box(things.cloth, -0.16, -0.1, 0.5, 0.2, 0.02);
      tube.box(things.brass, 0.32, -0.13, 0.12, 0.26, 0.02);
    }, -0.55);
  },
  (pen, dress, things, roll) => { // Paints the view
    for (const x of [0.2, 0.62]) pen.line(things.wood, 0.045, [0.42, -1.16], [x, 0]);
    pen.box(things.paper, 0.14, -1.02, 0.56, 0.52, 0.01);
    pen.at(0.42, -0.58, 0.3, (art) => (roll < 0.5 ? drawCat(art, things.red, pen.look.ink, 'sit') : drawBird(art, things.cloth, things.red, things.brass)));
    pen.line(things.wood, 0.05, [0.12, -0.47], [0.72, -0.47]);
    pen.at(-0.34, 0, 1, (body) => drawPerson(body, { ...dress(0), cap: 'beret' }, standing([[0.08, -0.46], [0.36, -0.74]], { arms: [1, 1] }), (p) => {
      p.ball(things.wood, 0.14, -0.44, 0.15, 0.08, 0.2);
      for (const [x, color] of [[0.06, things.red], [0.14, things.brass], [0.21, things.leaf]] as const) p.disc(color, x, -0.46, 0.028);
      p.line(things.wood, 0.03, [0.32, -0.7], [0.5, -0.84]);
    }));
  },
  (pen, dress, things) => { // Drums on pots and pans
    const tub = (x: number, w: number, h: number, color: string) => {
      pen.box(color, x - w / 2, -h, w, h, 0.03);
      pen.ball(light(pen.look, color, 0.4), x, -h, w / 2, 0.055);
    };
    pen.at(-0.32, -0.08, 0.95, (body) => drawPerson(body, dress(0), standing([[0.36, -0.74], [0.18, -0.92]], { mood: 'sing', arms: [1, -1] }), (p) => {
      p.line(things.wood, 0.03, [0.34, -0.74], [0.56, -0.52]);
      p.line(things.wood, 0.03, [0.16, -0.94], [0.4, -1.06]);
    }));
    tub(-0.02, 0.42, 0.42, things.metal);
    tub(0.38, 0.36, 0.34, things.red);
    tub(0.68, 0.24, 0.46, things.brass);
    for (const [x, y] of [[0.3, -0.62], [0.52, -0.7], [0.72, -0.66]] as const) pen.line(things.paper, 0.03, [x, y], [x + (x - 0.4) * 0.2, y - 0.14]);
  },
  (pen, dress, things) => { // Hauls up the pizza
    pen.line(things.metal, 0.05, [0.52, -1.42], [0.96, -1.42]);
    pen.line(things.metal, 0.05, [0.52, -1.42], [0.52, -0.1]);
    pen.ball(things.brass, 0.92, -1.36, 0.1);
    pen.line(things.paper, 0.03, [0.92, -1.42], [0.24, -0.94], [0.08, -0.5], [0.2, -0.04]);
    pen.at(-0.14, 0, 1, (body) => drawPerson(body, dress(0), { hip: [-0.1, -0.42], neck: [-0.18, -0.74], hands: [[0.32, -0.92], [0.18, -0.74]], feet: [[-0.1, 0], [0.24, 0]], arms: [1, 1], mood: 'wow' }));
    // The box hangs one floor lower
    pen.line(things.paper, 0.03, [1.0, -1.36], [1.0, 0.94]);
    pen.poly(things.paper, [[0.56, 1.2], [1.0, 0.92], [1.44, 1.2]], 0.02);
    pen.box(things.red, 0.5, 1.2, 1, 0.1, 0.02);
    pen.ball(things.brass, 1.0, 1.16, 0.42, 0.09);
    for (const [x, y] of [[0.78, 1.14], [0.96, 1.19], [1.14, 1.13], [1.28, 1.17]] as const) pen.disc(things.red, x, y, 0.055, 0.026);
    for (const x of [0.8, 1.0, 1.2]) pen.curve(things.paper, 0.025, [[x, 1.02], [x + 0.05, 0.92], [x - 0.03, 0.82], [x + 0.02, 0.72]]);
  },
  (pen, dress, things) => { // Barber
    pen.line(things.metal, 0.08, [0.28, -0.3], [0.28, 0]);
    pen.box(things.red, 0.08, -0.42, 0.42, 0.12, 0.04);
    pen.box(things.red, 0.44, -0.78, 0.1, 0.42, 0.04);
    pen.at(0.3, 0, 1, (body) => drawPerson(body, dress(1), { hip: [-0.04, -0.46], neck: [-0.02, -0.78], hands: [[0.1, -0.5], [0.12, -0.5]], feet: [[0.2, -0.06], [0.26, -0.06]], mood: 'grim' }), 0, true);
    pen.form(things.paper, (c) => {
      c.moveTo(0.26, -0.78);
      c.quadraticCurveTo(0.0, -0.7, -0.04, -0.34);
      c.quadraticCurveTo(0.2, -0.28, 0.48, -0.36);
      c.quadraticCurveTo(0.5, -0.7, 0.34, -0.78);
      c.closePath();
    });
    pen.at(-0.42, 0, 1, (body) => drawPerson(body, dress(0), standing([[0.42, -1.0], [0.38, -0.84]], { arms: [1, 1] }), (p) => {
      for (const turn of [-0.24, 0.24]) p.at(0.44, -1.0, 1, (blade) => blade.line(things.metal, 0.03, [0, 0], [0.2, 0]), turn - 0.1);
    }));
  },
  (pen, dress, things) => { // Dances to the gramophone
    pen.box(things.wood, 0.5, -0.36, 0.36, 0.36, 0.02);
    pen.limb(things.brass, [[0.68, -0.38], [0.66, -0.56], [0.76, -0.7]], [0.03, 0.05, 0.08]);
    pen.poly(things.brass, [[0.62, -0.68], [0.52, -1.0], [0.94, -0.98], [0.84, -0.62]]);
    pen.ball(deep(pen.look, things.brass, 0.3), 0.73, -0.99, 0.21, 0.06);
    pen.at(-0.42, 0, 0.98, (body) => drawPerson(body, dress(0), { hip: [0, -0.45], neck: [0.02, -0.78], hands: [[0.3, -0.88], [0.24, -0.6]], feet: [[-0.2, -0.04], [0.06, 0]], mood: 'smile' }));
    pen.at(0.1, 0, 0.92, (body) => drawPerson(body, { ...dress(1), dress: 'skirt' }, { hip: [0, -0.46], neck: [0, -0.78], hands: [[0.24, -0.94], [0.18, -0.7]], feet: [[-0.26, -0.12], [0.04, 0]] }), 0, true);
    notes(pen, things.paper, [[0.98, -1.2], [0.46, -1.34]]);
  },
  (pen, dress, things) => { // Naps in a hammock
    pen.line(things.metal, 0.04, [-0.84, -1.0], [-0.84, 0]);
    pen.line(things.metal, 0.04, [0.84, -1.0], [0.84, 0]);
    pen.at(0.14, -0.4, 0.92, (body) => drawPerson(body, dress(0), { hip: [0, -0.46], neck: [0, -0.8], hands: [[0.12, -0.56], [0.1, -0.6]], feet: [[0.02, -0.02], [0.06, -0.02]], mood: 'sleep', legs: [1, 1] }), -1.32);
    pen.form(things.cloth, (c) => {
      c.moveTo(-0.84, -0.96);
      c.bezierCurveTo(-0.5, -0.1, 0.5, -0.1, 0.84, -0.96);
      c.bezierCurveTo(0.5, -0.36, -0.5, -0.36, -0.84, -0.96);
    });
    for (const [x, r] of [[-0.5, 0.05], [-0.42, 0.07], [-0.3, 0.1]] as const) pen.arc(things.paper, 0.022, x, -1.26 - r * 2.4, r, 0.3, 5.6);
  },
  (pen, dress, things) => { // Feeds the pigeons
    pen.at(-0.4, 0, 1, (body) => drawPerson(body, dress(0), standing([[0.3, -0.7], [0.1, -0.5]], { nod: 0.16 }), (p) => {
      p.poly(things.paper, [[0.02, -0.52], [0.2, -0.52], [0.18, -0.3], [0.04, -0.3]]);
      for (const [x, y] of [[0.36, -0.6], [0.42, -0.46], [0.38, -0.34], [0.5, -0.3]] as const) p.disc(things.brass, x, y, 0.022);
    }));
    const wing = deep(pen.look, things.metal, 0.3);
    pen.at(0.22, 0, 0.36, (bird) => drawBird(bird, things.metal, wing, things.brass, true), 0, true);
    pen.at(0.66, 0, 0.4, (bird) => drawBird(bird, things.paper, things.metal, things.brass), 0, true);
    pen.at(0.72, -0.53, 0.34, (bird) => drawBird(bird, things.metal, wing, things.brass), 0, true);
  },
  (pen, dress, things) => { // Washing day: a tub and a line of socks
    pen.at(-0.42, 0, 1, (body) => drawPerson(body, dress(0), standing([[0.3, -0.46], [0.26, -0.42]], { neck: [0.1, -0.75], nod: 0.14 })));
    pen.box(things.metal, -0.24, -0.38, 0.6, 0.38, 0.05);
    for (const x of [-0.14, 0.04, 0.22]) pen.ball(things.paper, x, -0.4, 0.11, 0.08, 0, 0.018);
    const line = (t: number): Dot => [mix(-0.82, 0.86, t), -1.4 + Math.sin(t * Math.PI) * 0.1];
    pen.curve(things.paper, 0.024, [line(0), line(0.5), line(1)]);
    [things.red, things.brass, things.paper, things.cloth, things.cloth2].forEach((color, i) => {
      const [x, y] = line(0.12 + i * 0.19);
      pen.form(color, (c) => {
        c.moveTo(x - 0.06, y);
        c.lineTo(x + 0.06, y);
        c.lineTo(x + 0.06, y + 0.2);
        c.quadraticCurveTo(x + 0.2, y + 0.24, x + 0.18, y + 0.32);
        c.lineTo(x - 0.03, y + 0.32);
        c.quadraticCurveTo(x - 0.07, y + 0.28, x - 0.06, y);
      }, 0.02);
      pen.flat(deep(pen.look, color, 0.3), x - 0.055, y + 0.05, 0.11, 0.035);
    });
  },
  (pen, dress, things) => { // Cooks soup for the whole house
    pen.box(things.metal, 0.12, -0.4, 0.6, 0.4, 0.03);
    pen.disc(things.brass, 0.42, -0.2, 0.12, 0.08);
    pen.box(things.red, 0.16, -0.74, 0.52, 0.34, [0.02, 0.02, 0.08, 0.08]);
    pen.ball(things.brass, 0.42, -0.74, 0.27, 0.06);
    pen.at(-0.32, 0, 1, (body) => drawPerson(body, { ...dress(0), cap: 'chef' }, standing([[-0.14, -0.5], [0.42, -0.98]], { arms: [-1, 1] }), (p) => p.line(things.wood, 0.045, [0.42, -1.04], [0.68, -0.74])));
    for (const x of [0.36, 0.56]) pen.curve(things.paper, 0.03, [[x, -0.9], [x + 0.08, -1.04], [x - 0.04, -1.18], [x + 0.06, -1.34]]);
  },
  (pen, dress, things) => { // Soap bubbles and a child on a box
    pen.at(-0.36, 0, 1, (body) => drawPerson(body, dress(0), standing([[-0.2, -0.56], [-0.02, -0.5]], { arms: [-1, 1] })));
    pen.box(things.wood, 0.0, -0.26, 0.44, 0.26, 0.02);
    pen.at(0.2, -0.26, 0.72, (body) => drawPerson(body, dress(1), standing([[0.24, -0.9], [0.1, -0.54]], { mood: 'blow', nod: -0.1 }), (p) => p.stroke(things.brass, 0.03, (c) => c.ellipse(0.29, -0.95, 0.04, 0.07, 0, 0, TAU))));
    const film = light(pen.look, near(pen.look, 200, 0.7), 0.5);
    for (const [x, y, r] of [[0.58, -1.0, 0.09], [0.76, -1.22, 0.13], [0.52, -1.38, 0.07], [0.92, -0.92, 0.06]] as const) {
      pen.ball(withAlpha(film, 0.5), x, y, r, r, 0, 0.02);
      pen.arc(pen.look.pale, 0.024, x, y, r * 0.62, 3.4, 4.6);
    }
  },
];

/** On the stairs, which climb to the right. The origin is a step in the middle; `slope` is rise over run. */
type StairScene = (pen: Pen, dress: Dress, things: Things, slope: number) => void;
const STAIR_SCENES: readonly StairScene[] = [
  (pen, dress, things, slope) => // Carries the shopping home
    drawPerson(pen, dress(0), { hip: [0.02, -0.5], neck: [0.08, -0.82], hands: [[0.22, -0.46], [-0.08, -0.48]], feet: [[-0.16, 0.16 * slope], [0.16, -0.16 * slope]], arms: [1, -1] }, (p) => {
      for (const [x, color] of [[-0.09, things.paper], [0.23, things.red]] as const) {
        p.box(color, x - 0.13, -0.42, 0.26, 0.28, 0.02);
        p.arc(color, 0.025, x, -0.42, 0.06, Math.PI, TAU);
      }
      p.limb(things.leaf, [[0.18, -0.42], [0.14, -0.58]], [0.03, 0.04]);
      p.limb(things.brass, [[-0.14, -0.42], [-0.2, -0.62]], [0.035, 0.035]);
    }),
  (pen, dress, things, slope) => // Sits on a step and reads
    drawPerson(pen, dress(0), { hip: [0.06, -0.08], neck: [0.02, -0.42], hands: [[-0.26, -0.3], [-0.24, -0.26]], feet: [[-0.3, 0.3 * slope], [-0.22, 0.22 * slope]], arms: [-1, -1], legs: [1, 1], back: true, nod: -0.2 }, (p) => p.poly(things.red, [[-0.34, -0.46], [-0.14, -0.5], [-0.14, -0.26], [-0.32, -0.24]])),
  (pen, _, things, slope) => { // Cats go up in a row
    const furs = [pen.look.ink, things.brass, things.paper];
    furs.forEach((fur, i) => pen.at((i - 1) * 0.62, -(i - 1) * 0.62 * slope, 0.6, (cat) => drawCat(cat, fur, i ? pen.look.ink : things.brass, 'walk'), -Math.atan(slope) * 0.8));
  },
  (pen, dress, things, slope) => { // The double bass has to go up as well
    pen.at(-0.2, -0.5, 1, (bass) => {
      const body = things.red;
      bass.line(things.wood, 0.07, [0, -0.4], [0, -0.98]);
      bass.disc(things.wood, 0.02, -1.0, 0.06);
      bass.blob(body, [[0, -0.48], [0.2, -0.42], [0.2, -0.22], [0.14, -0.08], [0.3, 0.12], [0.24, 0.4], [0, 0.48], [-0.24, 0.4], [-0.3, 0.12], [-0.14, -0.08], [-0.2, -0.22], [-0.2, -0.42]]);
      for (const side of [-1, 1]) bass.curve(pen.look.ink, 0.026, [[side * 0.12, -0.04], [side * 0.09, 0.05], [side * 0.14, 0.16]]);
      bass.line(things.paper, 0.05, [-0.08, 0.2], [0.08, 0.2]);
      for (const x of [-0.025, 0.025]) bass.line(things.paper, 0.014, [x, -0.94], [x, 0.2]);
    }, -0.42);
    drawPerson(pen, dress(0), { hip: [0.06, -0.46], neck: [0.2, -0.74], hands: [[0.02, -0.84], [0.3, -0.5]], feet: [[-0.12, 0.12 * slope], [0.22, -0.22 * slope]], arms: [-1, -1], mood: 'grim' });
  },
  (pen, dress, things, slope) => { // The dog knows the way
    pen.at(0.46, -0.46 * slope, 0.62, (dog) => drawDog(dog, things.brass, pen.look.ink, things.red), -Math.atan(slope) * 0.7);
    pen.line(things.red, 0.025, [0.66, -0.46 * slope - 0.52], [0.0, -0.62]);
    pen.at(-0.32, 0.32 * slope, 1, (body) => drawPerson(body, dress(0), { hip: [-0.02, -0.46], neck: [-0.08, -0.78], hands: [[0.32, -0.66 - 0.1 * slope], [-0.14, -0.5]], feet: [[-0.16, 0.16 * slope], [0.18, -0.18 * slope]], arms: [1, -1] }));
  },
  (pen, dress, _, slope) => // Slides down the handrail
    pen.at(0, -0.62, 0.92, (body) => drawPerson(body, dress(0), { hip: [0, -0.04], neck: [0.12, -0.36], hands: [[0.36, -0.66], [-0.26, -0.5]], feet: [[-0.34, 0.2 + 0.1 * slope], [-0.36, 0.3 * slope]], arms: [1, -1], legs: [1, 1], back: true, mood: 'sing' })),
];

// scheme-mode: semantic — bg for the sky, foregrounds for bricks, iron, cloth and people
export const fireEscapeNeighbours: PatternGenerator = {
  name: 'fire-escape-neighbours',
  displayName: 'Fire Escape Neighbours',
  description:
    'Iron fire escape stairs zigzag down brick apartment houses, and the neighbours live out there: tomato tubs, a trumpet solo, chess, drying socks, a bath, a cat on every landing and a pizza that goes up by rope.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const stairSize = getParam(options, paramDefs, 'stairSize');
    const zigzag = getParam(options, paramDefs, 'zigzag');
    const neighbours = getParam(options, paramDefs, 'neighbours');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.148 * stairSize, 23);
    const [slideX, slideY, firstHue, firstScene, strideRoll] = rolls(forkRand(rand), 5);
    const stride = pick([3, 5, 7, 11], strideRoll);
    const houseAt = forkPlaces(rand);
    const floorAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.02);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const offX = (slideX - 0.5) * WIDE;
    // The middle of the picture is always inside a house; roofs or the street come into view with the seed
    const offY = mix(3.0, FLOOR * STOREYS + 0.4, slideY);
    const colors = single ? [look.brights[0], look.brights[1], look.brights[2]] : look.brights;
    const things: Things = {
      wood: near(look, 28, night ? 0.5 : 0.42),
      metal: toned(look, lerpColor(near(look, 215, 0.6), pale, 0.4), night ? 0.62 : 0.68),
      brass: near(look, 45, night ? 0.76 : 0.72),
      leaf: near(look, 135, night ? 0.56 : 0.42),
      red: near(look, 6, single ? 0.3 : 0.46),
      paper: toned(look, pale, night ? 0.93 : 0.97),
      cloth: near(look, 215, night ? 0.5 : 0.42),
      cloth2: near(look, 300, night ? 0.56 : 0.46),
    };
    const sky = night ? toned(look, lerpColor(bg, near(look, 230, 0.2), 0.5), 0.1) : lerpColor(bg, near(look, 205, 0.6), single ? 0.2 : 0.7);
    const iron = night ? light(look, near(look, 45, 0.7), 0.2) : toned(look, near(look, 225, 0.12), single ? 0.0 : 0.08);
    const step = night ? deep(look, iron, 0.42) : light(look, iron, 0.3);
    const run = mix(1.5, 3.1, zigzag);
    const landing = (WIDE - EDGE * 2 - run) / 2;

    pen.flat(sky, -halfX - 1, -halfY - 1, halfX * 2 + 2, halfY * 2 + 2);
    for (let row = Math.floor((-halfY - offY) / ROW); row <= Math.ceil((halfY - offY + ROOF) / ROW); row++) {
      const street = offY + row * ROW;
      const top = street - ROW + STREET;
      if (street + STREET < -halfY || top > halfY) continue;

      // Clouds or stars above the roofs
      for (let i = Math.floor((-halfX - offX) / 3.6) - 1; i * 3.6 + offX < halfX + 2; i++) {
        const [roll, high] = rolls(houseAt(row, i, 1), 2);
        const [x, y] = [offX + (i + roll * 0.6) * 3.6, top + 0.4 + high * 1.1];
        if (night) for (const [dx, dy] of [[0, 0], [1.1, 0.4], [2.1, -0.2]]) pen.disc(things.paper, x + dx, y + dy, 0.045);
        else for (const [dx, k] of [[-0.5, 0.6], [0, 1], [0.6, 0.7]]) pen.disc(light(look, sky, 0.6), x + dx, y - k * 0.1, 0.55 * k, 0.26 * k);
      }

      const houses: { col: number; x: number; floors: number; mirror: boolean; tones: Tones }[] = [];
      for (let col = Math.floor((-halfX - offX) / WIDE) - 1; offX + col * WIDE < halfX + 1; col++) {
        const x = offX + col * WIDE;
        const [tall, roofRoll, paneRoll, odd, clothRoll] = rolls(houseAt(row, col), 5);
        const hue = colors[wrap(col + row * 2 + Math.floor(firstHue * 8), colors.length)];
        const other = colors[wrap(col + row * 2 + 1 + Math.floor(clothRoll * 2) + Math.floor(firstHue * 8), colors.length)];
        const wall = night ? toned(look, lerpColor(hue, bg, 0.3), 0.24) : toned(look, lerpColor(hue, pale, single ? 0.5 : 0.24), single ? 0.72 : 0.62);
        const tones: Tones = {
          wall,
          joint: night ? deep(look, wall, 0.4) : light(look, wall, 0.4),
          odd: night ? light(look, wall, 0.1) : deep(look, wall, 0.13),
          stone: night ? light(look, wall, 0.42) : light(look, wall, 0.72),
          iron,
          frame: things.paper,
          cloth: toned(look, other, night ? 0.46 : 0.42),
          glass: night ? toned(look, near(look, 215, 0.2), 0.12) : toned(look, near(look, 210, 0.4), 0.36),
          lit: near(look, 45, night ? 0.82 : 0.84),
        };
        const floors = tall < 0.4 ? STOREYS - 1 : STOREYS;
        const mirror = wrap(col, 2) === 1;
        houses.push({ col, x, floors, mirror, tones });
        const eaves = street - (floors + 0.62) * FLOOR;
        pen.at(x, eaves, 1, (roof) => drawRoof(roof, tones, Math.floor(roofRoll * 4), odd));
        drawBricks(pen, tones, x, eaves, WIDE, street - eaves, odd);
        // Corner stones and a line of stone under every floor
        for (let k = 0; k * 0.29 < street - eaves; k++) for (const side of [0, 1]) {
          const w = (k % 2 ? 0.2 : 0.3) * 0.6;
          pen.flat(tones.stone, side ? x + WIDE - w : x, eaves + k * 0.29, w, 0.26);
        }
        const kind = Math.floor(paneRoll * 5);
        for (let j = 0; j <= floors; j++) {
          const y = street - j * FLOOR;
          if (y < -halfY - 0.2 || y - FLOOR > halfY + 1) continue;
          if (j) pen.flat(tones.stone, x, y + 0.1, WIDE, 0.1);
          if (j === 0) continue;
          for (const [i, at] of [0.95, WIDE / 2, WIDE - 0.95].entries()) {
            const view = floorAt(row, col, j, 10 + i)();
            pen.at(x + at, y - 0.28, 1, (pane) => drawPane(pane, tones, i === 1 && kind !== 3 ? kind : i === 1 ? 3 : kind === 3 ? 1 : kind, view));
          }
        }
        // Front door and shop window on the street
        const door = toned(look, other, night ? 0.4 : 0.34);
        pen.box(tones.stone, x + 2.12, street - 1.62, 1.16, 1.62, 0.03);
        pen.box(door, x + 2.26, street - 1.46, 0.88, 1.46, [0.4, 0.4, 0, 0]);
        pen.disc(things.brass, x + 2.98, street - 0.68, 0.05);
        pen.box(tones.lit, x + 2.44, street - 1.22, 0.52, 0.34, [0.2, 0.2, 0, 0], 0.016);
        for (const at of [0.5, 3.66]) {
          pen.box(tones.stone, x + at - 0.08, street - 1.34, 1.4, 1.06, 0.03);
          pen.box(night ? tones.lit : tones.glass, x + at, street - 1.26, 1.24, 0.9, 0.02);
          for (let i = 0; i < 4; i++) pen.ball(colors[wrap(i + col, colors.length)], x + at + 0.2 + i * 0.28, street - 0.5, 0.12, 0.14, 0, 0.016);
          for (let i = 0; i < 6; i++) pen.form(i % 2 ? things.paper : tones.cloth, (c) => {
            c.roundRect(x + at - 0.12 + i * 0.247, street - 1.5, 0.247, 0.36, [0, 0, 0.12, 0.12]);
          }, 0.014);
        }
      }

      // The street
      const paving = night ? toned(look, lerpColor(bg, pale, 0.3), 0.26) : lerpColor(bg, toned(look, near(look, 220, 0.6), 0.66), 0.5);
      pen.flat(paving, -halfX - 1, street, halfX * 2 + 2, STREET);
      pen.flat(deep(look, paving, 0.3), -halfX - 1, street + STREET - 0.2, halfX * 2 + 2, 0.2);
      for (let i = Math.floor((-halfX - offX) / 0.9); i * 0.9 + offX < halfX + 1; i++) pen.line(deep(look, paving, 0.16), 0.022, [offX + i * 0.9 + 0.2, street], [offX + i * 0.9 - 0.1, street + STREET - 0.2]);

      for (const { col, x, tones } of houses) {
        // A lamp and somebody on the way home
        const place = houseAt(row, col, 2);
        const [there, where, what] = rolls(place, 3);
        const post = x + WIDE;
        pen.box(iron, post - 0.16, street + 0.16, 0.32, 0.22, 0.03, 0);
        pen.line(iron, 0.08, [post, street + 0.2], [post, street - 1.36]);
        pen.poly(tones.lit, [[post - 0.18, street - 1.74], [post + 0.18, street - 1.74], [post + 0.11, street - 1.36], [post - 0.11, street - 1.36]]);
        pen.poly(iron, [[post - 0.24, street - 1.72], [post, street - 1.96], [post + 0.24, street - 1.72]], 0);
        if (there > neighbours) continue;
        const wear = outfitOf(look, forkRand(place), paving, ['none', 'cap', 'scarf', 'brim']);
        const at = x + mix(0.7, WIDE - 1.4, where);
        pen.disc(withAlpha(ink, 0.24), at, street + 0.44, 0.24, 0.045);
        pen.at(at, street + 0.44, 0.96, (body) => {
          drawPerson(body, wear, { hip: [0, -0.45], neck: [0.03, -0.77], hands: [[0.2, -0.52], [-0.12, -0.46]], feet: [[-0.17, -0.03], [0.17, 0]], arms: [1, -1] });
          if (what < 0.5) body.at(0.62, 0, 0.6, (dog) => drawDog(dog, things.brass, ink, things.red));
          else body.box(things.red, -0.24, -0.44, 0.24, 0.26, 0.02);
        }, 0, what > 0.72 || (what > 0.2 && what < 0.4));
      }

      for (const { col, x, floors, mirror, tones } of houses) {
        const sideOf = (j: number) => (wrap(j, 2) === 1) === mirror;
        /** The inner end of a landing, where the flights meet */
        const inner = (j: number): Dot => [sideOf(j) ? x + EDGE + landing : x + WIDE - EDGE - landing, street - j * FLOOR];
        const span = (j: number): Dot => (sideOf(j) ? [x + EDGE, x + EDGE + landing] : [x + WIDE - EDGE - landing, x + WIDE - EDGE]);
        const visible = (j: number) => street - j * FLOOR > -halfY - 2.4 && street - (j + 1) * FLOOR < halfY + 0.6;
        const flights = Array.from({ length: floors - 1 }, (_, j) => j + 1).filter(visible);
        const landings = Array.from({ length: floors }, (_, j) => j + 1).filter((j) => street - j * FLOOR > -halfY - 0.8 && street - j * FLOOR < halfY + 2);

        // One shadow for all the iron, to the lower right
        ctx.save();
        ctx.translate(0.26, 0.3);
        const shade = withAlpha(ink, night ? 0.5 : 0.24);
        pen.stroke(shade, 0.26, (c) => {
          for (const j of flights) {
            c.moveTo(...inner(j));
            c.lineTo(...inner(j + 1));
          }
        });
        pen.form(shade, (c) => landings.forEach((j) => c.rect(span(j)[0], street - j * FLOOR - 0.1, landing, 0.24)), 0);
        ctx.restore();

        for (const j of flights) drawFlight(pen, iron, step, inner(j), inner(j + 1), false);
        for (const j of landings) pen.at(0, street - j * FLOOR, 1, (deck) => drawLanding(deck, iron, step, ...span(j), false, sideOf(j) ? -1 : 1));

        // A ladder hangs down to the street
        const [lx] = inner(1);
        for (const dx of [-0.17, 0.17]) pen.line(iron, 0.06, [lx + dx + (sideOf(1) ? -0.3 : 0.3), street - FLOOR], [lx + dx + (sideOf(1) ? -0.3 : 0.3), street - 0.5]);
        for (let i = 0; i < 6; i++) pen.line(iron, 0.04, [lx - 0.17 + (sideOf(1) ? -0.3 : 0.3), street - 0.6 - i * 0.24], [lx + 0.17 + (sideOf(1) ? -0.3 : 0.3), street - 0.6 - i * 0.24]);

        const people = (seed: Rand): Dress => {
          const wears = [0, 1].map(() => outfitOf(look, forkRand(seed), tones.wall, ['none', 'none', 'cap', 'scarf', 'band', 'none', 'brim']));
          return (k) => wears[k];
        };
        for (const j of flights) {
          const place = floorAt(row, col, j, 1);
          const [there, what, where] = rolls(place, 3);
          const dress = people(place);
          if (there > neighbours * 0.8) continue;
          const [a, b] = [inner(j), inner(j + 1)];
          const right = b[0] > a[0];
          const [px, py] = between(a, b, mix(0.4, 0.6, where));
          pen.at(px, py - 0.06, 0.94, (spot) => pick(STAIR_SCENES, what)(spot, dress, things, FLOOR / run), 0, !right, 0.02);
        }
        for (const j of flights) drawFlight(pen, iron, step, inner(j), inner(j + 1), true);
        for (const j of landings) {
          const place = floorAt(row, col, j, 0);
          const [there, , catRoll, furRoll, roll] = rolls(place, 5);
          const dress = people(place);
          const [from, to] = span(j);
          const y = street - j * FLOOR;
          const index = wrap((j + col * 5 + row * 2) * stride + Math.floor(firstScene * LANDING_SCENES.length), LANDING_SCENES.length);
          const size = clamp(landing / 1.6, 0.74, 1);
          if (there < neighbours) pen.at((from + to) / 2, y - 0.05, size, (spot) => LANDING_SCENES[index](spot, dress, things, roll), 0, !sideOf(j), 0.02);
          pen.at(0, y, 1, (deck) => drawLanding(deck, iron, step, from, to, true, 1));
          // Every landing has its cat
          const fur = distinct(tones.wall, [pick([ink, things.paper, things.brass, toned(look, things.brass, 0.4)], furRoll), ink, things.paper], 110);
          const mark = distinct(fur, [ink, things.brass, things.paper], 90);
          const outer = sideOf(j) ? from : to;
          const inward = sideOf(j) ? 1 : -1;
          if (catRoll < 0.4) pen.at(outer + inward * 0.04, y - 0.55, 0.4, (cat) => drawCat(cat, fur, mark, 'sit'), 0, inward < 0);
          else if (catRoll < 0.7) pen.at(outer + inward * 0.1, y - 0.55, 0.38, (cat) => drawCat(cat, fur, mark, 'walk'), 0, inward < 0);
          else pen.at(outer + inward * 0.06, y - 0.54, 0.38, (cat) => drawCat(cat, fur, mark, 'sleep'), 0, inward > 0);
        }
      }
    }
    ctx.restore();
  },
};
