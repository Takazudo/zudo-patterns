import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'archSize', label: 'Arch Size', min: 0.85, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'height', label: 'Height (low to tall tiers)', min: 0, max: 1, step: 0.05, defaultValue: 0.6 },
  { type: 'slider', key: 'traffic', label: 'Traffic', min: 0.3, max: 1, step: 0.05, defaultValue: 0.85 },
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

function drawDuck(pen: Pen, body: string, head: string, beak: string) {
  const { look } = pen;
  pen.blob(body, [[-0.6, -0.42], [-0.3, -0.3], [0.1, -0.36], [0.4, -0.3], [0.42, -0.06], [0.1, 0.06], [-0.36, 0.04]]);
  pen.limb(head, [[0.28, -0.24], [0.32, -0.46], [0.34, -0.56]], [0.13, 0.1, 0.15]);
  pen.blob(beak, [[0.46, -0.62], [0.66, -0.56], [0.7, -0.5], [0.46, -0.48]]);
  pen.disc(look.ink, 0.38, -0.62, 0.03);
  pen.blob(deep(look, body, 0.24), [[-0.42, -0.3], [0, -0.28], [0.16, -0.16], [-0.1, -0.04], [-0.32, -0.12]], 0);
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
  sky: string;
  cloud: string;
  stone: string;
  shade: string;
  bright: string;
  water: string;
  foam: string;
  grass: string;
  leaf: string;
  road: string;
  wood: string;
  white: string;
  red: string;
  blue: string;
  gold: string;
  plum: string;
  coal: string;
  lamp: string;
}

const POSES = {
  walk: { hip: [0, -0.45], neck: [0.04, -0.77], hands: [[0.2, -0.48], [-0.14, -0.46]], feet: [[-0.17, -0.02], [0.16, 0]] },
  stand: { hip: [0, -0.45], neck: [0.01, -0.78], hands: [[0.12, -0.46], [-0.1, -0.44]], feet: [[-0.09, 0], [0.09, 0]] },
  wave: { hip: [0, -0.45], neck: [0, -0.78], hands: [[0.14, -0.44], [0.26, -1.04]], feet: [[-0.09, 0], [0.09, 0]], nod: -0.1 },
  work: { hip: [0, -0.45], neck: [0.04, -0.77], hands: [[0.28, -0.6], [0.34, -0.74]], feet: [[-0.12, 0], [0.11, 0]] },
  pull: { hip: [0.02, -0.42], neck: [0.2, -0.7], hands: [[-0.16, -0.5], [-0.2, -0.46]], feet: [[-0.26, -0.02], [0.14, 0]], mood: 'grim' },
  push: { hip: [-0.1, -0.42], neck: [0.12, -0.7], hands: [[0.36, -0.6], [0.36, -0.5]], feet: [[-0.38, -0.02], [-0.02, 0]], mood: 'grim' },
  sit: { hip: [0, -0.32], neck: [0.03, -0.66], hands: [[0.3, -0.46], [0.28, -0.42]], feet: [[0.26, 0], [0.18, 0.01]] },
  floor: { hip: [0, -0.1], neck: [0.02, -0.44], hands: [[0.26, -0.3], [0.22, -0.24]], feet: [[0.36, 0], [0.3, 0.01]] },
} as const satisfies Record<string, Pose>;

const wheel = (pen: Pen, things: Things, x: number, y: number, r: number) => {
  pen.ball(things.wood, x, y, r);
  pen.ball(things.road, x, y, r * 0.74, r * 0.74, 0, 0.01);
  for (let i = 0; i < 4; i++) pen.line(things.wood, 0.05, [x - Math.cos(i * 0.785) * r * 0.8, y - Math.sin(i * 0.785) * r * 0.8], [x + Math.cos(i * 0.785) * r * 0.8, y + Math.sin(i * 0.785) * r * 0.8]);
  pen.ball(things.gold, x, y, r * 0.2, r * 0.2, 0, 0.012);
};

const amphora = (pen: Pen, things: Things, color: string, x: number, y: number, size: number, turn = 0) =>
  pen.at(x, y, size, (jar) => {
    for (const side of [-1, 1]) jar.arc(color, 0.07, side * 0.17, -0.78, 0.12, side < 0 ? 1.4 : -1.8, side < 0 ? 5 : 1.7);
    jar.blob(color, [[-0.1, -0.98], [0.1, -0.98], [0.09, -0.72], [0.28, -0.5], [0.16, -0.14], [0, 0], [-0.16, -0.14], [-0.28, -0.5], [-0.09, -0.72]], 0.04);
    jar.box(color, -0.14, -1.04, 0.28, 0.09, 0.03, 0.03);
    jar.curve(things.coal, 0.05, [[-0.25, -0.48], [-0.12, -0.42], [0, -0.48], [0.12, -0.42], [0.25, -0.48]]);
  }, turn);

// ── Stonework ─────────

const openArch = (c: Ctx, x: number, foot: number, half: number, high: number, dx = 0, dy = 0) => {
  const spring = foot - high + half;
  c.moveTo(x - half + dx, foot + 0.02);
  c.lineTo(x - half + dx, spring + dy);
  c.arc(x + dx, spring + dy, half, Math.PI, TAU);
  c.lineTo(x + half + dx, foot + 0.02);
  c.closePath();
};

interface Tier {
  high: number;
  /** Openings per bay */
  per: number;
  pier: number;
}

const BAY = 3.6;
const ORDERS: readonly (readonly Tier[])[] = [
  [{ high: 3.3, per: 1, pier: 0.94 }, { high: 2.5, per: 1, pier: 0.9 }, { high: 1.3, per: 3, pier: 0.42 }],
  [{ high: 4.1, per: 1, pier: 0.84 }, { high: 2.7, per: 1, pier: 0.76 }],
  [{ high: 3.5, per: 1, pier: 1.0 }, { high: 2.1, per: 2, pier: 0.56 }, { high: 1.25, per: 3, pier: 0.42 }],
];

interface Opening {
  x: number;
  half: number;
  high: number;
}

const openingsOf = ({ high, per, pier }: Tier, x: number): Opening[] => {
  const pitch = BAY / per;
  return Array.from({ length: per }, (_, i) => ({ x: x + (i - (per - 1) / 2) * pitch, half: (pitch - pier) / 2, high: high - (per > 2 ? 0.34 : 0.5) }));
};

/** One row of arches from `from` to `to`, standing on y = 0 */
function drawTier(pen: Pen, things: Things, tier: Tier, bays: readonly number[], detail: boolean) {
  const { ctx, look } = pen;
  const openings = bays.flatMap((bay) => openingsOf(tier, bay * BAY));
  const [left, right] = [(bays[0] - 0.5) * BAY, (bays[bays.length - 1] + 0.5) * BAY];
  // The inside of the arches, seen a little from the right and from below
  for (const { x, half, high } of openings) pen.clip((c) => openArch(c, x, 0, half, high), () => {
    const [dx, dy] = [half * 0.26, half * 0.12];
    ctx.beginPath();
    ctx.rect(x - half - 1, -high - 1, half * 2 + 2, high + 2);
    openArch(ctx, x, 0, half, high, dx, dy);
    ctx.fillStyle = things.shade;
    ctx.fill('evenodd');
    if (!detail) return;
    const spring = -high + half;
    for (let i = 0; i < 9; i++) {
      const a = Math.PI + (i / 9) * Math.PI * 0.94;
      pen.line(deep(look, things.shade, 0.24), 0.022, [x + Math.cos(a) * half, spring + Math.sin(a) * half], [x + dx + Math.cos(a) * half, spring + dy + Math.sin(a) * half]);
    }
    for (let y = spring + 0.4; y < 0; y += 0.4) pen.line(deep(look, things.shade, 0.24), 0.022, [x - half, y], [x - half + dx, y + dy * 0.5]);
  });
  const wall = (c: Ctx) => {
    c.rect(left, -tier.high, right - left, tier.high);
    for (const { x, half, high } of openings) openArch(c, x, 0, half, high);
  };
  ctx.save();
  ctx.beginPath();
  wall(ctx);
  ctx.fillStyle = things.stone;
  ctx.fill('evenodd');
  ctx.clip('evenodd');
  // Blocks in many shades, with joints
  const course = tier.per > 2 ? 0.3 : 0.4;
  for (let j = 0; j * course < tier.high; j++) {
    const y = -(j + 1) * course;
    for (let i = Math.floor(left / 0.72) - 1; i * 0.72 < right; i++) {
      const tone = wrap(i * 7 + j * 11 + ((i * j) % 3), 9);
      if (tone < 5) pen.flat(tone < 2 ? lerpColor(things.stone, things.bright, 0.55) : deep(look, things.stone, tone === 2 ? 0.16 : 0.08), i * 0.72 + (j % 2) * 0.36, y, 0.72, course);
      if (detail) pen.line(deep(look, things.stone, 0.3), 0.02, [i * 0.72 + (j % 2) * 0.36, y], [i * 0.72 + (j % 2) * 0.36, y + course]);
    }
    pen.line(deep(look, things.stone, 0.3), 0.022, [left, y], [right, y]);
  }
  ctx.restore();
  // Wedge stones
  for (const { x, half, high } of openings) {
    const spring = -high + half;
    const count = half > 0.8 ? 13 : 9;
    const thick = half > 0.8 ? 0.34 : half > 0.5 ? 0.22 : 0.15;
    for (let i = 0; i < count; i++) {
      const [a, b] = [Math.PI + (i / count) * Math.PI, Math.PI + ((i + 1) / count) * Math.PI];
      const reach = half + thick * (i === (count - 1) / 2 ? 1.34 : 1);
      const at = (angle: number, r: number): Dot => [x + Math.cos(angle) * r, spring + Math.sin(angle) * r];
      // The left side of the arch faces the light
      const tone = (i % 2 ? 0.55 : 0.18) + (i < count / 2 ? 0.24 : -0.1);
      pen.poly(tone > 0 ? lerpColor(things.stone, things.bright, clamp(tone)) : things.stone, [at(a, half), at(b, half), at(b, reach), at(a, reach)], 0.02);
    }
    for (const side of [-1, 1]) {
      pen.flat(side < 0 ? things.bright : deep(look, things.stone, 0.22), side < 0 ? x + half + 0.02 : x - half - 0.1, spring + 0.1, 0.08, -spring - 0.1);
      pen.box(things.bright, side < 0 ? x - half - thick : x + half - 0.05, spring, thick + 0.05, 0.13, 0.02, 0.018);
    }
  }
  // The ledge on top
  pen.flat(withAlpha(look.ink, 0.24), left, -tier.high, right - left, 0.13);
  pen.box(things.bright, left - 0.1, -tier.high - 0.2, right - left + 0.2, 0.22, 0, 0.02);
  if (detail) for (let x = left + 0.18; x < right; x += 0.36) pen.flat(deep(look, things.stone, 0.26), x, -tier.high + 0.02, 0.16, 0.09);
}

// ── Life in the big arches. The floor is y = 0, there is room for 2.6 by 1.9. ─────────

type Scene = (pen: Pen, things: Things, wears: readonly Outfit[], roll: number) => void;

function drawWash(pen: Pen, things: Things, colors: readonly string[], half: number, y: number, roll: number) {
  const { look } = pen;
  pen.curve(things.wood, 0.03, [[-half, y], [0, y + 0.14], [half, y]]);
  const first = Math.floor(roll * 5);
  const count = Math.floor(half * 3.4);
  for (let i = 0; i < count; i++) {
    const x = mix(-half + 0.3, half - 0.3, i / Math.max(1, count - 1));
    const color = colors[(i + first) % colors.length];
    pen.at(x, y + 0.14 * (1 - (x / half) ** 2), 1, (peg) => {
      const kind = (i + first) % 4;
      if (kind === 0) peg.poly(color, [[-0.13, 0], [0.13, 0], [0.26, 0.12], [0.18, 0.2], [0.12, 0.15], [0.12, 0.44], [-0.12, 0.44], [-0.12, 0.15], [-0.18, 0.2], [-0.26, 0.12]]);
      else if (kind === 1) peg.poly(color, [[-0.12, 0], [0.12, 0], [0.15, 0.5], [0.03, 0.5], [0, 0.16], [-0.03, 0.5], [-0.15, 0.5]]);
      else if (kind === 2) for (const dx of [-0.09, 0.07]) peg.poly(color, [[dx - 0.04, 0], [dx + 0.04, 0], [dx + 0.04, 0.2], [dx + 0.13, 0.26], [dx + 0.11, 0.32], [dx - 0.04, 0.32]]);
      else {
        peg.poly(color, [[-0.2, 0], [0.2, 0], [0.22, 0.46], [-0.18, 0.46]]);
        for (const dy of [0.14, 0.3]) peg.line(distinct(color, [look.pale, look.ink], 80), 0.05, [-0.19, dy], [0.2, dy]);
      }
      for (const dx of [-0.1, 0.1]) peg.line(things.wood, 0.035, [dx, -0.06], [dx, 0.05]);
    }, (wrap(i * 5 + first, 7) / 7 - 0.5) * 0.24);
  }
}

const SCENES: readonly Scene[] = [
  // Washing day
  (pen, things, [wear], roll) => {
    drawWash(pen, things, [things.white, things.red, things.gold, things.blue, things.plum], 1.3, -1.42, roll);
    pen.at(0.72, 0, 0.9, (p) => {
      drawPerson(p, wear, { ...POSES.wave, hands: [[-0.2, -1.0], [0.24, -1.02]] });
      p.poly(things.gold, [[-0.72, -0.26], [-0.24, -0.26], [-0.3, 0], [-0.66, 0]]);
      p.blob(things.white, [[-0.7, -0.26], [-0.56, -0.4], [-0.4, -0.36], [-0.26, -0.27]]);
    });
  },
  // Dinner with a view
  (pen, things, [one, two]) => {
    for (const [x, wear] of [[-0.8, one], [0.8, two]] as const) {
      pen.box(things.wood, x - 0.2, -0.3, 0.4, 0.09, 0.02);
      for (const dx of [-0.15, 0.15]) pen.line(things.wood, 0.05, [x + dx, -0.24], [x + dx, 0]);
      pen.at(x, 0, 0.92, (p) => drawPerson(p, wear, POSES.sit), 0, x > 0);
    }
    pen.line(things.wood, 0.08, [0, -0.44], [0, 0]);
    pen.box(things.white, -0.46, -0.52, 0.92, 0.12, 0.03);
    pen.poly(things.red, [[-0.46, -0.42], [0.46, -0.42], [0.38, -0.26], [0.2, -0.36], [0, -0.26], [-0.2, -0.36], [-0.38, -0.26]], 0.014);
    amphora(pen, things, things.gold, 0.04, -0.52, 0.42);
    pen.ball(things.red, -0.26, -0.58, 0.08);
    pen.ball(things.leaf, 0.3, -0.58, 0.1, 0.07);
  },
  // A swing on the keystone
  (pen, things, [wear, other], roll) => pen.at(0, -1.86, 1, (rope) => {
    for (const dx of [-0.15, 0.15]) rope.line(things.wood, 0.035, [dx * 0.6, 0], [dx, 1.32]);
    rope.box(things.wood, -0.24, 1.3, 0.48, 0.08, 0.02);
    rope.at(0, 1.62, 0.84, (p) => drawPerson(p, roll < 0.5 ? wear : other, { hip: [0, -0.42], neck: [-0.08, -0.74], hands: [[0.16, -0.86], [0.18, -0.82]], feet: [[0.4, -0.24], [0.34, -0.2]], nod: -0.24, mood: 'wow' }));
  }, (roll - 0.5) * 0.7),
  // The painter paints exactly this
  (pen, things, [wear]) => {
    for (const [a, b] of [[0.34, 0.16], [0.7, 0.92], [0.52, 0.56]]) pen.line(things.wood, 0.05, [a, -1.2], [b, 0]);
    pen.box(things.white, 0.16, -1.2, 0.84, 0.62, 0.02);
    pen.flat(things.sky, 0.2, -1.16, 0.76, 0.54);
    pen.form(things.stone, (c) => {
      c.rect(0.2, -1.0, 0.76, 0.38);
      for (const x of [0.33, 0.58, 0.83]) {
        c.moveTo(x + 0.09, -0.62);
        c.lineTo(x + 0.09, -0.8);
        c.arc(x, -0.8, 0.09, 0, Math.PI, true);
        c.lineTo(x - 0.09, -0.62);
        c.closePath();
      }
    }, 0);
    pen.at(-0.34, 0, 0.95, (p) => drawPerson(p, { ...wear, cap: 'beret' }, POSES.work, (h) => {
      h.line(things.wood, 0.03, [0.34, -0.74], [0.54, -0.84]);
      h.ball(things.red, 0.54, -0.84, 0.03, 0.03, 0, 0.01);
      h.ball(things.wood, 0.26, -0.54, 0.16, 0.1, 0.2);
      for (const [x, color] of [[0.18, things.red], [0.26, things.gold], [0.34, things.blue]] as const) h.disc(color, x, -0.55, 0.032);
    }));
  },
  // Too tired for traffic
  (pen, things, [wear], roll) => {
    for (const side of [-1, 1]) pen.line(things.wood, 0.03, [side * 1.32, -1.24], [side * 0.74, -0.7]);
    pen.at(0, -0.42, 0.95, (p) => drawPerson(p, wear, { hip: [0.12, -0.08], neck: [-0.24, -0.2], hands: [[-0.36, -0.22], [0.06, -0.24]], feet: [[0.62, -0.26], [0.6, -0.2]], nod: -0.95, mood: 'sleep' }));
    pen.form(roll < 0.5 ? things.red : things.gold, (c) => {
      c.moveTo(-0.8, -0.74);
      c.quadraticCurveTo(0, 0.02, 0.8, -0.74);
      c.quadraticCurveTo(0, -0.34, -0.8, -0.74);
    });
    pen.at(0.7, 0, 0.5, (cat) => drawCat(cat, things.gold, things.wood, 'sit'));
  },
  // The band rehearses. The dog knows all songs.
  (pen, things, [one, two]) => {
    pen.at(-0.66, 0, 0.92, (p) => drawPerson(p, one, { ...POSES.stand, hands: [[0.3, -0.72], [0.08, -0.52]], mood: 'sing' }, (h) => {
      h.limb(things.wood, [[0.1, -0.5], [0.46, -0.78]], [0.03, 0.02]);
      h.ball(things.wood, 0.06, -0.48, 0.18, 0.13, -0.6);
    }));
    pen.at(0.14, 0, 0.92, (p) => drawPerson(p, two, { ...POSES.stand, hands: [[0.34, -0.84], [0.26, -0.8]], mood: 'blow' }, (h) => h.limb(things.gold, [[0.12, -0.88], [0.56, -0.76]], [0.02, 0.045])));
    pen.at(0.92, 0, 0.6, (dog) => drawDog(dog, things.white, things.coal, things.red, true));
    for (const [x, y] of [[-0.2, -1.36], [0.72, -1.22], [0.4, -1.5]]) {
      pen.disc(things.coal, x, y, 0.06, 0.045, -0.3);
      pen.line(things.coal, 0.026, [x + 0.05, y], [x + 0.05, y - 0.22], [x + 0.15, y - 0.17]);
    }
  },
  // Lemons
  (pen, things, [wear]) => {
    for (const [x, s] of [[-0.86, 1], [0.86, 0.86]]) {
      pen.line(things.wood, 0.08 * s, [x, -0.3], [x, -0.8 * s]);
      pen.ball(things.leaf, x, -1.02 * s, 0.4 * s, 0.38 * s);
      for (const [dx, dy] of [[-0.2, -0.1], [0.12, -0.2], [0.02, 0.1], [0.24, 0.06]]) pen.ball(things.gold, x + dx * s, (-1.02 + dy) * s, 0.075, 0.09, 0.5, 0.014);
      pen.poly(things.red, [[x - 0.26, -0.4], [x + 0.26, -0.4], [x + 0.18, 0], [x - 0.18, 0]]);
    }
    pen.at(-0.12, 0, 0.92, (p) => drawPerson(p, { ...wear, cap: 'straw' }, POSES.work, (h) => {
      h.box(things.blue, 0.24, -0.76, 0.22, 0.2, 0.03);
      h.line(things.blue, 0.045, [0.44, -0.62], [0.62, -0.78]);
      for (const x of [0.66, 0.72, 0.78]) h.line(things.water, 0.02, [x, -0.76], [x + 0.03, -0.5]);
    }));
  },
  // The sculptor made the foot first
  (pen, things, [wear]) => {
    pen.box(things.stone, -0.02, -0.4, 1.0, 0.4, 0.02);
    pen.blob(things.white, [[0.12, -0.42], [0.08, -0.62], [0.2, -0.86], [0.22, -1.26], [0.56, -1.26], [0.54, -0.86], [0.78, -0.66], [1.0, -0.56], [0.98, -0.42]]);
    for (const x of [0.78, 0.86, 0.94]) pen.line(deep(pen.look, things.white, 0.4), 0.024, [x, -0.6 + (x - 0.78) * 0.3], [x + 0.01, -0.45]);
    for (const [x, y] of [[-0.1, -0.1], [0.05, -0.02], [-0.24, -0.02]]) pen.ball(things.white, x, y - 0.03, 0.06, 0.045, 0, 0.012);
    pen.at(-0.52, 0, 0.95, (p) => drawPerson(p, wear, { ...POSES.work, hands: [[0.42, -0.78], [0.2, -1.08]] }, (h) => {
      h.line(things.coal, 0.035, [0.4, -0.78], [0.56, -0.76]);
      h.line(things.wood, 0.04, [0.18, -1.08], [0.36, -0.98]);
      h.box(things.wood, 0.3, -1.08, 0.12, 0.2, 0.02);
    }));
  },
  // Bread comes out of the wall
  (pen, things, [wear]) => {
    pen.form(things.red, (c) => {
      c.moveTo(-0.02, 0);
      c.lineTo(-0.02, -0.6);
      c.bezierCurveTo(0, -1.36, 1.2, -1.36, 1.22, -0.6);
      c.lineTo(1.22, 0);
      c.closePath();
    });
    pen.form(things.coal, (c) => openArch(c, 0.58, -0.3, 0.32, 0.5), 0.05, things.stone);
    pen.blob(things.gold, [[0.36, -0.32], [0.42, -0.56], [0.54, -0.44], [0.62, -0.64], [0.72, -0.46], [0.8, -0.32]], 0);
    pen.at(-0.62, 0, 0.92, (p) => drawPerson(p, { ...wear, cap: 'chef', top: things.white, trim: things.red }, POSES.work, (h) => {
      h.line(things.wood, 0.045, [0.1, -0.56], [0.86, -0.66]);
      h.ball(things.gold, 0.96, -0.72, 0.17, 0.1);
    }));
  },
  // Looking for the source
  (pen, things, [wear]) => {
    for (const x of [0.2, 0.44, 0.68]) pen.line(things.wood, 0.05, [0.44, -0.76], [x, 0]);
    pen.limb(things.gold, [[0.06, -0.68], [0.5, -0.94], [1.02, -1.26]], [0.07, 0.1, 0.13]);
    pen.ball(things.sky, 1.06, -1.29, 0.06, 0.13, -0.55);
    pen.line(things.red, 0.1, [0.66, -1.12], [0.76, -0.98]);
    pen.at(-0.32, 0, 0.94, (p) => drawPerson(p, wear, { ...POSES.work, neck: [0.1, -0.74], hands: [[0.38, -0.66], [0.3, -0.7]], nod: -0.3 }));
    pen.at(-0.98, 0, 0.5, (owl) => {
      owl.blob(things.wood, [[-0.3, -0.2], [-0.32, -0.8], [0, -0.96], [0.32, -0.8], [0.3, -0.2], [0, 0]]);
      for (const x of [-0.13, 0.13]) {
        owl.ball(things.gold, x, -0.68, 0.13);
        owl.disc(things.coal, x, -0.68, 0.055);
      }
      owl.facet(things.gold, [-0.05, -0.58], [0.05, -0.58], [0, -0.46]);
    });
  },
  // Short at the back, please
  (pen, things, [one, two]) => {
    pen.box(things.wood, 0.1, -0.36, 0.46, 0.1, 0.02);
    for (const x of [0.16, 0.5]) pen.line(things.wood, 0.05, [x, -0.3], [x, 0]);
    pen.at(0.32, 0, 0.92, (p) => {
      drawPerson(p, one, { ...POSES.sit, hip: [0, -0.4], neck: [0, -0.74] });
      p.poly(things.white, [[-0.14, -0.76], [0.14, -0.76], [0.3, -0.36], [-0.24, -0.36]]);
    });
    pen.at(-0.46, 0, 0.95, (p) => drawPerson(p, two, { ...POSES.work, hands: [[0.3, -0.8], [0.44, -0.98]] }, (h) => {
      for (const dy of [-0.04, 0.05]) h.line(things.coal, 0.025, [0.42, -0.98], [0.6, -0.98 + dy]);
    }));
    pen.box(things.gold, 0.92, -1.3, 0.3, 0.5, 0.14);
    pen.flat(things.sky, 0.96, -1.26, 0.22, 0.42, 0.1);
  },
];

/** In arches that hold one person */
const NOOKS: readonly Scene[] = [
  (pen, things, [wear]) => pen.at(0, 0, 0.86, (p) => drawPerson(p, wear, POSES.wave)),
  (pen, things, _, roll) => pen.at(0, 0, 0.62, (cat) => drawCat(cat, roll < 0.5 ? things.coal : things.gold, things.white, roll < 0.6 ? 'sit' : 'walk')),
  (pen, things, _, roll) => drawWash(pen, things, [things.red, things.white, things.gold, things.blue], 0.58, -0.94, roll),
  (pen, things) => {
    for (const [x, color] of [[-0.24, things.gold], [0.24, things.red]] as const) amphora(pen, things, color, x, 0, 0.62);
  },
  (pen, things, [wear]) => pen.at(-0.14, 0, 0.84, (p) => drawPerson(p, wear, POSES.floor, (h) => {
    h.poly(things.white, [[0.18, -0.4], [0.34, -0.46], [0.36, -0.26], [0.2, -0.2]]);
  })),
  (pen, things) => pen.at(0, 0, 0.74, (goat) => drawGoat(goat, things.white, things.coal, things.gold)),
];

/** In the smallest arches */
const HOLES: readonly Scene[] = [
  (pen, things) => pen.at(0, 0, 0.5, (dove) => drawBird(dove, things.white, things.sky, things.gold)),
  (pen, things, _, roll) => {
    pen.poly(things.red, [[-0.15, -0.24], [0.15, -0.24], [0.1, 0], [-0.1, 0]]);
    pen.ball(things.leaf, 0, -0.36, 0.22, 0.18);
    for (const [x, y] of [[-0.12, -0.4], [0.02, -0.5], [0.13, -0.36]]) pen.ball(roll < 0.5 ? things.gold : things.white, x, y, 0.06, 0.06, 0, 0.014);
  },
  (pen, things) => {
    // Young swallows are always hungry
    pen.form(things.wood, (c) => {
      c.arc(0, -0.2, 0.25, 0, Math.PI);
      c.closePath();
    });
    for (const x of [-0.14, 0, 0.14]) {
      pen.ball(things.coal, x, -0.26, 0.07);
      pen.facet(things.gold, [x - 0.05, -0.36], [x + 0.05, -0.36], [x, -0.26]);
    }
  },
  (pen, things, _, roll) => pen.at(0, 0, 0.42, (cat) => drawCat(cat, roll < 0.5 ? things.gold : things.coal, things.white, 'sit')),
  (pen, things, [wear]) => pen.at(0, 0.06, 0.62, (p) => drawPerson(p, wear, POSES.wave)),
  () => undefined,
];

// ── On top: paper boats in the channel ─────────

function drawPaperBoat(pen: Pen, things: Things, color: string, crew: number, wear: Outfit) {
  const { look } = pen;
  pen.poly(light(look, color, 0.25), [[-0.34, -0.34], [0, -0.96], [0.34, -0.34]]);
  pen.facet(deep(look, color, 0.16), [0, -0.96], [0.34, -0.34], [0, -0.34]);
  if (crew === 0) pen.at(-0.5, -0.24, 0.52, (p) => drawPerson(p, wear, POSES.wave));
  if (crew === 1) pen.at(0.46, -0.3, 0.42, (cat) => drawCat(cat, things.gold, things.coal, 'sit'));
  if (crew === 2) pen.at(-0.44, -0.24, 0.56, (duck) => drawDuck(duck, things.white, things.leaf, things.gold));
  pen.poly(color, [[-0.92, -0.42], [-0.3, -0.3], [0.3, -0.3], [0.92, -0.42], [0.56, 0.12], [-0.56, 0.12]]);
  pen.facet(deep(look, color, 0.14), [0.3, -0.3], [0.92, -0.42], [0.56, 0.12], [0.1, 0.12]);
  pen.line(deep(look, color, 0.3), 0.02, [-0.3, -0.3], [-0.56, 0.12]);
}

const TOPS: readonly Scene[] = [
  (pen, things, [wear], roll) => drawPaperBoat(pen, things, things.white, Math.floor(roll * 3), wear),
  (pen, things, [wear], roll) => drawPaperBoat(pen, things, things.red, Math.floor(roll * 3), wear),
  (pen, things, [wear]) => pen.at(0, 0.1, 0.95, (p) => { // Lane swimming
    drawPerson(p, { ...wear, cap: 'cap', striped: true }, { hip: [-0.44, -0.12], neck: [-0.08, -0.22], hands: [[0.38, -0.5], [0.3, -0.14]], feet: [[-0.86, -0.2], [-0.84, -0.06]], nod: 0.7 });
    for (const [x, y] of [[-0.98, -0.3], [-0.84, -0.4], [0.5, -0.24]]) p.ball(things.foam, x, y, 0.07, 0.07, 0, 0.012);
  }),
  (pen, things, _, roll) => {
    for (let i = 0; i < 3; i++) pen.at(0.6 - i * 0.62, 0.02, i ? 0.44 : 0.66, (duck) => drawDuck(duck, i ? things.gold : things.white, i ? things.gold : roll < 0.5 ? things.leaf : things.white, things.red));
  },
  (pen, things, [wear], roll) => drawPaperBoat(pen, things, things.gold, Math.floor(roll * 3), wear),
];

// ── On the road ─────────

interface Convoy {
  wide: number;
  draw: Scene;
}

const CONVOYS: readonly Convoy[] = [
  { wide: 5.4, draw: (pen, things, [wear]) => { // The flock has the right of way
    [[-1.9, -0.16], [-0.9, -0.2], [0.1, -0.14], [1.1, -0.2], [-1.4, 0.12], [-0.3, 0.14], [0.7, 0.12]].forEach(([x, y], i) => pen.at(x, y, 0.92, (sheep) => drawSheep(sheep, i === 4 ? things.coal : things.white, i === 4 ? things.white : things.coal, i === 1)));
    pen.at(2.1, 0.06, 1.05, (p) => drawPerson(p, { ...wear, cap: 'hood' }, POSES.walk, (h) => h.curve(things.wood, 0.045, [[0.3, 0], [0.28, -1.0], [0.4, -1.2], [0.52, -1.04]])));
    pen.at(-2.5, 0.08, 0.7, (dog) => drawDog(dog, things.white, things.wood, things.red));
  } },
  { wide: 3.7, draw: (pen, things, [wear]) => { // Oil and wine
    for (const [i, x] of [-1.42, -1.02, -0.62].entries()) amphora(pen, things, [things.gold, things.red, things.gold][i], x, -0.5, 0.86, (i - 1) * 0.08);
    pen.box(things.wood, -1.74, -0.6, 1.5, 0.22, 0.03);
    pen.line(things.wood, 0.07, [-0.3, -0.5], [0.7, -0.6]);
    wheel(pen, things, -1.0, -0.3, 0.3);
    pen.at(0.98, 0, 1.0, (ox) => drawCow(ox, things.wood, things.white, things.red));
    pen.at(0.02, 0, 1, (p) => drawPerson(p, wear, POSES.walk));
  } },
  { wide: 3.4, draw: (pen, things, [one, two]) => { // A nose is delivered
    pen.blob(things.white, [[-1.5, -0.46], [-1.36, -0.78], [-1.0, -1.1], [-0.72, -1.62], [-0.44, -1.6], [-0.4, -1.0], [-0.24, -0.72], [-0.3, -0.46]]);
    pen.blob(deep(pen.look, things.white, 0.3), [[-1.24, -0.54], [-1.1, -0.68], [-0.92, -0.58], [-1.04, -0.5]], 0.014);
    pen.curve(deep(pen.look, things.white, 0.3), 0.03, [[-0.72, -0.86], [-0.6, -0.7], [-0.66, -0.52]]);
    for (const x of [-1.2, -0.6]) pen.line(things.wood, 0.04, [x, -0.44], [x + 0.14, -1.1]);
    pen.box(things.wood, -1.7, -0.5, 1.6, 0.18, 0.03);
    for (const x of [-1.36, -0.46]) wheel(pen, things, x, -0.2, 0.2);
    pen.line(things.wood, 0.035, [-0.1, -0.42], [0.4, -0.5], [1.2, -0.5]);
    pen.at(0.58, 0, 1, (p) => drawPerson(p, one, POSES.pull));
    pen.at(1.36, 0, 1, (p) => drawPerson(p, two, POSES.pull));
  } },
  { wide: 2.5, draw: (pen, things, [wear]) => { // It wanted to see the mountains
    pen.at(0, 0, 1.5, (animal) => drawElephant(animal, toned(pen.look, lerpColor(things.blue, things.white, 0.3), pen.look.night ? 0.6 : 0.58), things.red, things.gold), 0, false, 0.018);
    pen.at(-0.2, -1.42, 0.82, (p) => drawPerson(p, wear, { hip: [0, -0.1], neck: [0.02, -0.43], hands: [[0.2, -0.3], [0.3, -0.7]], feet: [[0.2, 0.22], [0.28, 0.2]] }));
  } },
  { wide: 3.6, draw: (pen, things, [one, two, three]) => { // One column, nearly new
    for (const x of [-0.66, 0.0, 0.66, 1.2]) pen.ball(things.wood, x, -0.13, 0.13);
    pen.box(things.white, -0.7, -0.7, 1.9, 0.44, 0.04);
    for (const y of [-0.6, -0.48, -0.36]) pen.line(deep(pen.look, things.white, 0.26), 0.026, [-0.62, y], [1.12, y]);
    pen.box(things.bright, 1.14, -0.82, 0.2, 0.68, 0.04);
    pen.box(things.bright, -0.84, -0.78, 0.18, 0.6, 0.04);
    pen.at(-1.24, 0, 1, (p) => drawPerson(p, one, POSES.push));
    pen.at(-1.7, 0.02, 1, (p) => drawPerson(p, two, POSES.push));
    pen.at(0.28, -0.7, 0.8, (p) => drawPerson(p, three, { ...POSES.wave, hands: [[0.24, -0.6], [0.34, -0.7]] }));
  } },
  { wide: 1.9, draw: (pen, things, [wear]) => { // Melons, and one that got away
    for (const [x, y] of [[0.16, -0.62], [0.5, -0.62], [0.84, -0.62], [0.33, -0.86], [0.67, -0.86]]) {
      pen.ball(things.leaf, x, y, 0.2, 0.17);
      pen.curve(light(pen.look, things.leaf, 0.5), 0.03, [[x - 0.05, y - 0.14], [x, y], [x - 0.05, y + 0.14]]);
    }
    pen.poly(things.red, [[-0.04, -0.52], [1.06, -0.52], [0.94, -0.26], [0.1, -0.26]]);
    wheel(pen, things, 0.8, -0.18, 0.18);
    pen.at(-0.44, 0, 1, (p) => drawPerson(p, { ...wear, cap: 'straw' }, POSES.push));
    pen.ball(things.leaf, 1.4, -0.14, 0.17, 0.15, 0.5);
  } },
  { wide: 3.3, draw: (pen, things, wears) => { // A school trip on one rope
    pen.at(1.3, 0, 1.05, (p) => drawPerson(p, wears[0], { ...POSES.walk, hands: [[0.24, -1.04], [-0.24, -0.46]] }, (h) => {
      h.line(things.wood, 0.035, [0.24, -0.9], [0.26, -1.5]);
      h.poly(things.red, [[0.26, -1.5], [0.64, -1.4], [0.26, -1.26]]);
    }));
    pen.curve(things.white, 0.04, [[1.06, -0.48], [0.4, -0.36], [-0.4, -0.36], [-1.4, -0.36]]);
    for (let i = 0; i < 4; i++) pen.at(0.62 - i * 0.62, 0, 0.62 + (i % 2) * 0.06, (p) => drawPerson(p, wears[1 + i], i === 2 ? POSES.wave : POSES.walk));
  } },
  { wide: 3.1, draw: (pen, things, [one, two]) => { // Somebody important
    pen.box(things.plum, -0.56, -1.34, 1.12, 1.0, [0.1, 0.1, 0.04, 0.04]);
    pen.box(things.gold, -0.68, -1.48, 1.36, 0.18, 0.06);
    pen.box(things.coal, -0.36, -1.18, 0.72, 0.56, 0.06);
    pen.at(0, -0.62, 0.52, (cat) => drawCat(cat, things.white, things.coal, 'sit'));
    pen.poly(things.red, [[-0.36, -1.18], [-0.14, -1.18], [-0.32, -0.62], [-0.36, -0.62]]);
    pen.poly(things.red, [[0.36, -1.18], [0.14, -1.18], [0.32, -0.62], [0.36, -0.62]]);
    pen.at(-1.12, 0, 1, (p) => drawPerson(p, one, { ...POSES.walk, hands: [[0.2, -0.5], [0.22, -0.46]] }));
    pen.at(1.12, 0, 1, (p) => drawPerson(p, two, { ...POSES.walk, hands: [[-0.22, -0.5], [-0.2, -0.46]] }));
    pen.line(things.gold, 0.065, [-1.3, -0.5], [1.3, -0.5]);
  } },
  { wide: 1.4, draw: (pen, things, _, roll) => pen.at(0, 0, 1.1, (snail) => drawSnail(snail, things.gold, roll < 0.5 ? things.red : things.plum, things.white)) },
  { wide: 1.6, draw: (pen, things, [wear], roll) => { // Late again
    pen.at(-0.2, 0, 1.05, (p) => drawPerson(p, { ...wear, top: things.white, trim: things.red }, { hip: [0, -0.46], neck: [0.14, -0.76], hands: [[0.34, -0.74], [-0.24, -0.6]], feet: [[-0.38, -0.2], [0.3, -0.06]], mood: 'wow' }));
    pen.at(0.76, 0, 0.6, (dog) => drawDog(dog, roll < 0.5 ? things.coal : things.white, things.wood, things.gold));
  } },
];

const swallow = (pen: Pen, color: string, belly: string, x: number, y: number, size: number, turn: number) =>
  pen.at(x, y, size, (bird) => {
    bird.form(color, (c) => {
      c.moveTo(0.36, 0);
      c.quadraticCurveTo(0.2, -0.12, 0.04, -0.07);
      c.quadraticCurveTo(-0.1, -0.42, -0.42, -0.5);
      c.quadraticCurveTo(-0.2, -0.24, -0.18, -0.04);
      c.lineTo(-0.62, -0.12);
      c.lineTo(-0.34, 0.01);
      c.lineTo(-0.6, 0.12);
      c.lineTo(-0.16, 0.06);
      c.quadraticCurveTo(-0.14, 0.26, -0.3, 0.44);
      c.quadraticCurveTo(0, 0.32, 0.08, 0.07);
      c.quadraticCurveTo(0.22, 0.1, 0.36, 0);
    }, 0.02);
    bird.disc(belly, 0.16, 0.02, 0.11, 0.035);
  }, turn);

/** A mason in a basket on a rope that is fixed at y = `top` */
function drawMason(pen: Pen, things: Things, wear: Outfit, top: number) {
  pen.line(things.wood, 0.04, [0, top], [0, -1.3]);
  for (const x of [-0.4, 0.4]) pen.line(things.wood, 0.035, [0, -1.3], [x, -0.4]);
  pen.at(0, -0.06, 0.9, (p) => drawPerson(p, { ...wear, cap: 'cap' }, { ...POSES.stand, hands: [[0.3, -0.78], [0.46, -0.86]] }, (h) => {
    h.line(things.wood, 0.045, [0.44, -0.86], [0.52, -0.92]);
    h.poly(things.white, [[0.5, -1.02], [0.7, -0.98], [0.56, -0.84]]);
  }));
  pen.poly(things.gold, [[-0.44, -0.44], [0.44, -0.44], [0.34, 0], [-0.34, 0]]);
  for (const y of [-0.32, -0.2, -0.09]) pen.line(deep(pen.look, things.gold, 0.4), 0.025, [-0.4 - y * 0.1, y], [0.4 + y * 0.1, y]);
  pen.box(things.wood, -0.5, -0.5, 1.0, 0.1, 0.04);
}

const cypress = (pen: Pen, color: string, x: number, y: number, size: number) =>
  pen.form(color, (c) => {
    c.moveTo(x, y - 2.0 * size);
    c.bezierCurveTo(x + 0.44 * size, y - 1.1 * size, x + 0.32 * size, y - 0.1 * size, x + 0.06 * size, y);
    c.lineTo(x - 0.06 * size, y);
    c.bezierCurveTo(x - 0.32 * size, y - 0.1 * size, x - 0.44 * size, y - 1.1 * size, x, y - 2.0 * size);
  }, 0);

// scheme-mode: semantic — bg tints sky and stone, foregrounds for people, cloth and boats
export const aqueductArchTraffic: PatternGenerator = {
  name: 'aqueduct-arch-traffic',
  displayName: 'Aqueduct Arch Traffic',
  description:
    'Tall Roman aqueducts in two and three tiers of wedge stone arches, and everybody uses them: paper boats and swimmers on top, washing lines, dinners and swings in the arches, masons in baskets, swallows, sheep, carts and an elephant on the road below.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const archSize = getParam(options, paramDefs, 'archSize');
    const tall = getParam(options, paramDefs, 'height');
    const traffic = getParam(options, paramDefs, 'traffic');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.088 * archSize, 17);
    const [slideX, slideY, firstOrder, firstScene, firstNook, firstTop, firstConvoy, hillRoll, climb] = rolls(forkRand(rand), 9);
    const cellAt = forkPlaces(rand);
    const day = (hue: number, level: number, after: number) => near(look, hue, night ? after : level);
    const sky = lerpColor(day(205, single ? 0.72 : 0.74, 0.16), bg, night ? 0.2 : 0.12);
    const stone = toned(look, lerpColor(near(look, 42, 0.7), lerpColor(ink, pale, 0.7), single ? 0.5 : 0.42), night ? 0.56 : single ? 0.8 : 0.78);
    const things: Things = {
      sky,
      cloud: night ? light(look, sky, 0.16) : toned(look, pale, 0.98),
      stone,
      shade: deep(look, stone, night ? 0.6 : 0.5),
      bright: light(look, stone, night ? 0.34 : 0.62),
      water: day(205, single ? 0.4 : 0.44, 0.44),
      foam: toned(look, pale, night ? 0.88 : 0.98),
      grass: day(105, single ? 0.6 : 0.58, 0.28),
      leaf: day(135, single ? 0.42 : 0.42, 0.44),
      road: lerpColor(day(40, single ? 0.86 : 0.84, 0.3), bg, 0.2),
      wood: day(28, single ? 0.36 : 0.4, 0.42),
      white: toned(look, pale, night ? 0.9 : 0.99),
      red: day(6, single ? 0.44 : 0.48, 0.54),
      blue: day(215, single ? 0.3 : 0.42, 0.52),
      gold: day(45, single ? 0.72 : 0.72, 0.76),
      plum: day(300, single ? 0.5 : 0.44, 0.52),
      coal: toned(look, ink, 0.06),
      lamp: near(look, 45, 0.86),
    };
    const clothes = single ? [things.white, things.red, things.gold] : [things.red, things.gold, things.blue, things.white, things.plum, things.leaf];
    const fine = unit > 26;

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.022);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const stretch = mix(0.74, 1.16, tall);
    const HIGH = 7.0 * stretch + 3.0;
    const offY = mix(0.8, 5.6, slideY);
    // Everything climbs a little to one side, but the piers stay upright
    const slope = (climb < 0.5 ? -1 : 1) * mix(0.05, 0.085, wrap(climb * 2, 1));
    ctx.transform(1, slope, 0, 1, 0, 0);
    const sway = Math.abs(slope) * halfX;

    for (let row = Math.floor((-halfY - sway - offY) / HIGH) - 1; row <= Math.ceil((halfY + sway - offY) / HIGH) + 1; row++) {
      const ground = offY + row * HIGH;
      const roof = ground + 1.5 - HIGH;
      // Where this row enters and leaves the picture
      const [enter, leave] = [(-halfY - ground - 2.6) / slope, (halfY - roof + 1.6) / slope].sort((a, b) => a - b);
      const [left, right] = [Math.max(-halfX, enter) - 1, Math.min(halfX, leave) + 1];
      if (left >= right) continue;
      const offX = (slideX + wrap(row, 2) * 0.5) * BAY;
      const order = ORDERS[wrap(row + Math.floor(firstOrder * ORDERS.length), ORDERS.length)].map((tier) => ({ ...tier, high: Math.max(tier.high * stretch, (BAY / tier.per - tier.pier) / 2 + 0.75) }));
      const total = order.reduce((sum, tier) => sum + tier.high + 0.2, 0);
      const [phase, farRoll, leanRoll] = rolls(cellAt(row, 0, 9), 3);
      const bays: number[] = [];
      for (let bay = Math.floor((left - offX) / BAY - 0.5); (bay - 0.5) * BAY + offX < right; bay++) bays.push(bay);

      // Clouds hide where the row above ends
      const puff = (c: Ctx) => {
        for (let i = Math.floor((left - offX) / 1.5) - 1; i * 1.5 + offX < right + 1; i++) {
          const x = offX + i * 1.5;
          const r = 0.86 + Math.sin(i * 2.3 + phase * TAU) * 0.26;
          c.moveTo(x + r * 1.2, roof + 0.4);
          c.ellipse(x, roof + 0.4, r * 1.2, r, 0, 0, TAU);
        }
      };
      pen.form(things.cloud, puff, 0.03, deep(look, sky, 0.16));
      const air = ctx.createLinearGradient(0, roof + 0.3, 0, ground);
      air.addColorStop(0, things.cloud);
      air.addColorStop(0.16, sky);
      air.addColorStop(1, light(look, sky, night ? 0.1 : 0.5));
      pen.flat(air, left, roof + 0.4, right - left, ground - roof);

      // Another aqueduct in the haze
      const far = lerpColor(light(look, sky, night ? 0.1 : 0.3), stone, night ? 0.42 : 0.72);
      const farBase = ground - 1.0;
      const farHigh = total * mix(0.62, 0.78, farRoll);
      const pitch = 1.7;
      const lean = leanRoll < 0.5 ? -0.05 : 0.05;
      const rise = (x: number) => Math.sin(x * 0.17 + phase * TAU) * 0.5 + lean * 2;
      ctx.beginPath();
      for (let x = left; x <= right + 0.4; x += 0.4) ctx.lineTo(x, farBase - farHigh + rise(x));
      ctx.lineTo(right + 0.4, farBase + 1.2);
      ctx.lineTo(left, farBase + 1.2);
      ctx.closePath();
      for (let i = Math.floor(left / pitch) - 1; i * pitch < right + pitch; i++) {
        const x = (i + farRoll) * pitch;
        const lift = rise(x);
        openArch(ctx, x, farBase + 1.18, 0.6, farHigh * 0.5 + 1.0 - lift);
        openArch(ctx, x, farBase - farHigh * 0.52 + lift, 0.6, farHigh * 0.3);
        for (const dx of [-0.42, 0.42]) openArch(ctx, x + dx, farBase - farHigh * 0.85 + lift, 0.26, farHigh * 0.11);
      }
      ctx.fillStyle = far;
      ctx.fill('evenodd');
      pen.stroke(light(look, far, 0.4), 0.1, (c) => {
        for (let x = left; x <= right + 0.4; x += 0.4) c.lineTo(x, farBase - farHigh + rise(x));
      });
      pen.stroke(light(look, far, 0.24), 0.07, (c) => {
        for (let x = left; x <= right + 0.4; x += 0.4) c.lineTo(x, farBase - farHigh * 0.5 + rise(x));
      });

      // Hills with cypresses
      const hill = (x: number, k: number) => Math.sin(x * 0.36 + phase * TAU * (k + 1) + hillRoll * 5) * 0.44 + Math.sin(x * 0.83 + k * 2) * 0.14;
      for (const [k, base] of [[0, -1.9], [1, -1.1]] as const) {
        const color = lerpColor(light(look, sky, night ? 0.06 : 0.36), k ? things.grass : lerpColor(things.grass, things.gold, single ? 0 : 0.4), k ? 0.8 : 0.5);
        pen.form(color, (c) => {
          for (let x = left; x <= right + 0.4; x += 0.4) c.lineTo(x, ground + base + hill(x, k));
          c.lineTo(right + 0.4, ground + 0.3);
          c.lineTo(left, ground + 0.3);
          c.closePath();
        }, 0);
        for (const bay of bays) for (let i = 0; i < 2; i++) {
          const [dx, size, there] = rolls(cellAt(row, bay, 20 + k * 2 + i), 3);
          const x = offX + (bay - 0.3 + (i + dx * 0.7) * 0.5) * BAY;
          if (there < 0.7) cypress(pen, lerpColor(color, things.leaf, 0.7), x, ground + base + hill(x, k) + 0.1, (0.5 + size * 0.3) * (k ? 1 : 0.7));
        }
      }

      // The aqueduct
      let foot = ground;
      const crown = ground - total;
      order.forEach((tier, level) => {
        pen.at(offX, foot, 1, (wall) => drawTier(wall, things, tier, bays, fine));
        if (level === 0) for (const bay of bays) {
          // High up in the lowest arches there is still room
          const place = cellAt(row, bay, 4);
          const [what, there, roll] = rolls(place, 3);
          const wear = outfitOf(look, forkRand(place), sky, ['none', 'cap', 'straw'], clothes);
          const [{ half, high }] = openingsOf(tier, 0);
          if (there * 1.5 > traffic) continue;
          pen.at(offX + bay * BAY, foot, 1, (arch) => {
            if (what < 0.5) drawWash(arch, things, [things.white, things.red, things.gold, things.blue, things.plum], half, half - high + 0.1, roll);
            else arch.at(half * 0.14, -high + half * 0.1, 1, (rope) => {
              const long = high - 0.86;
              for (const dx of [-0.17, 0.17]) rope.line(things.wood, 0.035, [dx * 0.6, 0], [dx, long]);
              rope.box(things.wood, -0.26, long, 0.52, 0.08, 0.02);
              rope.at(0, long + 0.34, 0.92, (p) => drawPerson(p, wear, { hip: [0, -0.42], neck: [-0.1, -0.74], hands: [[0.16, -0.9], [0.18, -0.86]], feet: [[0.42, -0.28], [0.36, -0.22]], nod: -0.24, mood: 'wow' }));
            }, (roll - 0.5) * 0.6);
          });
        }
        else for (const bay of bays) openingsOf(tier, bay * BAY).forEach(({ x, half }, i) => {
          const place = cellAt(row, bay, 40 + level * 5 + i);
          const [sceneRoll, there, flip] = rolls(place, 3);
          const wears = [0, 1].map(() => outfitOf(look, forkRand(place), sky, ['none', 'cap', 'straw', 'scarf', 'band', 'none'], clothes));
          if (there * 0.94 > traffic) return;
          pen.at(offX + x + half * 0.08, foot - 0.01, 1, (arch) => {
            if (night && half > 0.8) arch.disc(withAlpha(things.lamp, 0.2), 0, -0.9, 1.1);
            const list = half > 0.8 ? SCENES : half > 0.5 ? NOOKS : HOLES;
            const first = half > 0.8 ? firstScene : firstNook;
            const index = half > 0.8 ? bay * 5 + row * 3 : bay * 3 + row * 2 + i * (half > 0.5 ? 1 : 4);
            list[wrap(index + Math.floor(first * list.length), list.length)](arch, things, wears, sceneRoll);
          }, 0, half > 0.8 && flip < 0.5);
        });
        foot -= tier.high + 0.2;
      });

      // Water on top, with everything that floats
      pen.box(things.stone, left, crown - 0.56, right - left, 0.3, 0, 0.02);
      pen.flat(things.water, left, crown - 0.42, right - left, 0.4);
      pen.flat(light(look, things.water, 0.5), left, crown - 0.42, right - left, 0.06);
      for (const bay of bays) {
        const place = cellAt(row, bay, 1);
        const [what, there, dx] = rolls(place, 3);
        const wears = [0, 1].map(() => outfitOf(look, forkRand(place), sky, ['none', 'cap', 'straw', 'none'], clothes));
        const x = offX + (bay + (dx - 0.5) * 0.24) * BAY;
        for (const [sx, w] of [[-1.5, 0.5], [-0.7, 0.3], [0.9, 0.6]]) pen.line(things.foam, 0.045, [offX + bay * BAY + sx, crown - 0.24], [offX + bay * BAY + sx + w, crown - 0.24]);
        if (there * 0.9 < traffic) pen.at(x, crown - 0.24, 1.08, (boat) => TOPS[wrap(bay * 2 + row + Math.floor(firstTop * TOPS.length), TOPS.length)](boat, things, wears, what));
      }
      pen.box(things.bright, left, crown - 0.2, right - left, 0.28, 0, 0.02);
      if (fine) for (let x = Math.floor((left - offX) / 0.9) * 0.9 + offX; x < right; x += 0.9) pen.line(deep(look, things.stone, 0.3), 0.022, [x, crown - 0.18], [x, crown + 0.06]);

      for (const bay of bays) {
        const place = cellAt(row, bay, 2);
        const [basketRoll, basketAt, birdX, birdY, birdTurn] = rolls(place, 5);
        const wear = outfitOf(look, forkRand(place), stone, ['cap'], clothes);
        const pierX = offX + (bay + 0.5) * BAY;
        // One leak in five bays
        if (wrap(bay + row * 2, 5) === 0) {
          const start: Dot = [pierX - 0.1, crown + 0.1];
          const end: Dot = [pierX + 0.72, ground + 0.5];
          pen.blob(things.coal, [[start[0] - 0.2, start[1] - 0.12], [start[0] + 0.04, start[1] - 0.04], [start[0] + 0.2, start[1] - 0.14], [start[0] + 0.12, start[1] + 0.12], [start[0] - 0.1, start[1] + 0.08]], 0);
          const jet = (color: string, w: number, shift: number) => pen.stroke(color, w, (c) => {
            c.moveTo(start[0] + shift, start[1]);
            c.bezierCurveTo(start[0] + 0.5 + shift, start[1] + 0.1, end[0] + shift, start[1] + 1.2, end[0] + shift, end[1]);
          });
          jet(things.water, 0.26, 0);
          jet(things.foam, 0.07, -0.05);
          jet(light(look, things.water, 0.5), 0.05, 0.07);
          pen.at(end[0], ground + 0.5, 1, (p) => {
            drawPerson(p, wear, { ...POSES.stand, hands: [[0.12, -0.46], [0.14, -0.96]] }, (h) => h.line(things.wood, 0.04, [0.14, -0.8], [0.04, -1.5]));
            p.form(things.red, (c) => {
              c.moveTo(-0.66, -1.3);
              c.bezierCurveTo(-0.5, -1.86, 0.54, -1.86, 0.7, -1.3);
              for (let i = 0; i < 4; i++) c.quadraticCurveTo(0.53 - i * 0.34, -1.42, 0.36 - i * 0.34, -1.3);
              c.closePath();
            });
            for (const x of [-0.2, 0.24]) p.curve(deep(look, things.red, 0.36), 0.026, [[0.03, -1.72], [x * 0.8, -1.5], [x, -1.32]]);
            for (const [x, y] of [[-0.76, -1.36], [0.8, -1.4], [-0.6, -1.6], [0.62, -1.66], [-0.86, -1.1], [0.92, -1.12]]) p.ball(things.foam, x, y, 0.07, 0.07, 0, 0.012);
            p.disc(things.water, 0, 0.02, 0.8, 0.11);
          });
        } else if (basketRoll < 0.12 + traffic * 0.4) {
          const y = mix(crown + 2.0, ground - 1.2, basketAt);
          pen.at(pierX - 0.05, y, 1, (basket) => {
            // Fresh stones where the mason has been
            basket.box(things.white, 0.28, -1.12, 0.42, 0.3, 0.02, 0.02);
            basket.line(things.wood, 0.1, [-0.34, crown - y - 0.02], [0.2, crown - y - 0.02]);
            drawMason(basket, things, wear, crown - y);
          });
        }
        const bird = night ? light(look, sky, 0.4) : things.coal;
        for (let i = 0; i < 2; i++) swallow(pen, bird, things.white, offX + (bay + birdX - 0.5 + i * 0.3) * BAY, mix(crown - 1.6, crown + 1.4, wrap(birdY + i * 0.4, 1)), 0.62 - i * 0.12, (birdTurn - 0.5) * 1.6);
      }

      // The road
      pen.flat(things.grass, left, ground, right - left, 2.6);
      pen.flat(deep(look, things.grass, 0.24), left, ground, right - left, 0.1);
      pen.flat(things.road, left, ground + 0.2, right - left, 0.86);
      for (let i = Math.floor((left - offX) / 0.8) - 1; i * 0.8 + offX < right; i++) for (const [k, y] of [0.2, 0.5, 0.78].entries()) {
        const x = offX + (i + k * 0.37) * 0.8;
        pen.line(deep(look, things.road, 0.22), 0.024, [x, ground + y], [x - 0.05, ground + y + 0.26]);
        pen.line(deep(look, things.road, 0.22), 0.024, [x, ground + y], [x + 0.8, ground + y]);
      }
      const stretchOf = BAY * 2.4;
      for (let part = Math.floor((left - offX) / stretchOf) - 1; (part - 0.2) * stretchOf + offX < right; part++) {
        let x = offX + part * stretchOf;
        const end = x + stretchOf - 0.2;
        for (let i = 0; i < 4; i++) {
          const place = cellAt(row, part, 60 + i);
          const [there, roll] = rolls(place, 2);
          const wears = Array.from({ length: 5 }, () => outfitOf(look, forkRand(place), things.road, ['none', 'cap', 'straw', 'scarf', 'band', 'brim', 'none'], clothes));
          const { wide, draw } = CONVOYS[wrap(part * 4 + row * 3 + i + Math.floor(firstConvoy * CONVOYS.length), CONVOYS.length)];
          if (x + wide > end) continue;
          if (there * 0.85 < traffic) pen.at(x + wide / 2, ground + 0.76, 1, (road) => draw(road, things, wears, roll));
          x += wide + 0.3;
        }
      }
      for (const bay of bays) {
        const [a, b, c] = rolls(cellAt(row, bay, 3), 3);
        for (const [dx, s] of [[a, 1], [b * 0.9 + 0.1, 0.7]]) {
          const [x, y] = [offX + (bay - 0.5 + dx) * BAY, ground + 1.28];
          for (const lean of [-0.24, -0.08, 0.08, 0.24]) pen.line(things.leaf, 0.05, [x, y + 0.1], [x + lean * s, y - 0.26 * s]);
          pen.ball(c < 0.5 ? things.red : things.gold, x + 0.05, y - 0.3 * s, 0.08, 0.08, 0, 0.014);
        }
      }
    }
    ctx.restore();
  },
};
