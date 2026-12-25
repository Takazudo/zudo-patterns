import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, tossLayout, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'canopySize', label: 'Canopy Size', min: 0.85, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'crowd', label: 'Crowd', min: 0.4, max: 1, step: 0.05, defaultValue: 0.85 },
  { type: 'slider', key: 'windDrift', label: 'Wind Drift', min: 0, max: 1, step: 0.05, defaultValue: 0.35 },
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
  hide: string;
  blush: string;
}
type Dress = (k: number) => Outfit;

interface Load {
  /** Where the ropes hold it: x and height above its foot */
  hooks: readonly Dot[];
  draw: (pen: Pen, dress: Dress, things: Things) => void;
}

const hanging = (hands: Pose['hands'], more: Partial<Pose> = {}): Pose => ({ hip: [0, -0.45], neck: [0.01, -0.77], hands, feet: [[-0.14, -0.02], [0.14, 0]], ...more });

// ── What comes down: its foot at y = 0, about one and a half units wide ─────────

const LOADS: readonly Load[] = [
  { // Cow in a sling
    hooks: [[-0.42, -0.86], [0.3, -0.88]],
    draw: (pen, _, things) => {
      pen.at(0, 0, 1.26, (animal) => drawCow(animal, things.paper, pen.look.night ? things.hide : pen.look.ink, things.blush));
      pen.box(things.red, -0.3, -0.92, 0.42, 0.68, 0.04);
      pen.flat(things.brass, -0.3, -0.64, 0.42, 0.08);
    },
  },
  { // The post
    hooks: [[0, -1.12]],
    draw: (pen, _, things) => {
      pen.blob(things.wood, [[-0.16, -1.02], [0.16, -1.02], [0.44, -0.7], [0.56, -0.2], [0.3, 0], [-0.3, 0], [-0.56, -0.2], [-0.44, -0.7]]);
      pen.box(things.red, -0.18, -1.06, 0.36, 0.1, 0.04);
      pen.box(things.paper, -0.26, -0.58, 0.52, 0.36, 0.02);
      pen.line(deep(pen.look, things.paper, 0.5), 0.03, [-0.26, -0.57], [0, -0.38], [0.26, -0.57]);
      for (const [x, y, turn] of [[-0.78, -0.7, -0.4], [0.76, -0.94, 0.5], [0.86, -0.3, -0.3], [-0.72, -1.24, 0.7], [0.42, -1.4, 0.2]] as const) pen.at(x, y, 1, (letter) => {
        letter.box(things.paper, -0.14, -0.1, 0.28, 0.2, 0.01);
        letter.line(deep(pen.look, things.paper, 0.5), 0.02, [-0.13, -0.09], [0, 0.02], [0.13, -0.09]);
      }, turn);
    },
  },
  { // Picnic with guests
    hooks: [[-0.72, -0.62], [0.72, -0.62]],
    draw: (pen, dress, things) => {
      pen.at(-0.66, -0.04, 0.92, (body) => drawPerson(body, dress(0), { hip: [-0.02, -0.38], neck: [0.03, -0.71], hands: [[0.3, -0.72], [0.28, -0.64]], feet: [[0.2, 0], [0.28, 0]] }, (p) => p.poly(things.red, [[0.26, -0.82], [0.38, -0.82], [0.36, -0.68], [0.28, -0.68]])));
      pen.at(0.66, -0.04, 0.92, (body) => drawPerson(body, dress(1), { hip: [-0.02, -0.38], neck: [0.03, -0.71], hands: [[0.26, -0.62], [0.3, -0.88]], feet: [[0.2, 0], [0.28, 0]], mood: 'sing' }), 0, true);
      for (const x of [-0.9, 0.9]) pen.box(things.wood, x - 0.26, -0.36, 0.5, 0.08, 0.02);
      for (const s of [-1, 1]) pen.line(things.wood, 0.06, [s * 0.18, -0.56], [s * 0.44, 0]);
      pen.box(things.paper, -0.56, -0.64, 1.12, 0.12, 0.02);
      for (let i = 0; i < 6; i += 2) pen.flat(things.red, -0.54 + i * 0.186, -0.64, 0.16, 0.12);
      pen.ball(things.brass, -0.2, -0.7, 0.13, 0.07);
      pen.ball(things.leaf, 0.16, -0.72, 0.12, 0.09);
    },
  },
  { // Tuba
    hooks: [[0, -0.7]],
    draw: (pen, dress, things) => drawPerson(pen, dress(0), hanging([[0.1, -0.6], [0.28, -0.56]], { mood: 'blow' }), (p) => {
      p.stroke(deep(p.look, things.brass, 0.6), 0.15, (c) => c.ellipse(0.06, -0.52, 0.27, 0.2, 0.2, 0, TAU));
      p.stroke(things.brass, 0.12, (c) => c.ellipse(0.06, -0.52, 0.27, 0.2, 0.2, 0, TAU));
      p.limb(things.brass, [[-0.2, -0.54], [-0.32, -0.9], [-0.42, -1.04]], [0.06, 0.09, 0.14]);
      p.poly(things.brass, [[-0.5, -0.92], [-0.82, -1.1], [-0.5, -1.48], [-0.3, -1.12]]);
      p.ball(deep(p.look, things.brass, 0.34), -0.66, -1.29, 0.26, 0.08, -0.86);
    }),
  },
  { // Wedding cake
    hooks: [[-0.66, -0.16], [0.66, -0.16]],
    draw: (pen, _, things) => {
      pen.ball(things.metal, 0, -0.08, 0.8, 0.12);
      [[1.16, 0.38], [0.84, 0.34], [0.52, 0.3]].reduce((y, [w, h], i) => {
        pen.box(i % 2 ? things.blush : things.paper, -w / 2, y - h, w, h, 0.05);
        const drops = 6 - i;
        pen.form(i % 2 ? things.paper : things.red, (c) => {
          c.moveTo(-w / 2, y - h);
          for (let k = 0; k < drops; k++) c.quadraticCurveTo(-w / 2 + ((k + 0.5) / drops) * w, y - h + 0.24, -w / 2 + ((k + 1) / drops) * w, y - h);
          c.closePath();
        }, 0.014);
        return y - h;
      }, -0.1);
      for (const x of [-0.12, 0.12]) {
        pen.line(things.brass, 0.05, [x, -1.12], [x, -1.28]);
        pen.ball(things.brass, x, -1.34, 0.04, 0.065, 0, 0.012);
      }
    },
  },
  { // Bath time in the open air
    hooks: [[-0.8, -0.6], [0.8, -0.62]],
    draw: (pen, dress, things) => {
      const wear = dress(0);
      pen.at(-0.24, -0.1, 0.96, (body) => drawPerson(body, { ...wear, top: wear.skin, cap: 'bobble', striped: false }, { hip: [-0.02, -0.3], neck: [-0.06, -0.62], hands: [[0.24, -0.84], [-0.3, -0.5]], feet: [[0.3, -0.1], [0.34, -0.1]], arms: [1, -1], mood: 'sing' }, (p) => {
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
      for (const [x, y, r] of [[0.06, -0.7, 0.15], [0.3, -0.74, 0.17], [0.55, -0.7, 0.13], [0.8, -1.05, 0.08], [0.98, -1.26, 0.06]] as const) pen.ball(light(pen.look, things.water, 0.7), x, y, r, r, 0, 0.018);
    },
  },
  { // Sheep, not worried at all
    hooks: [[-0.3, -0.84], [0.24, -0.84]],
    draw: (pen, _, things) => {
      pen.at(0, 0, 1.22, (animal) => drawSheep(animal, things.paper, pen.look.night ? things.hide : pen.look.ink));
      pen.box(things.cloth, -0.26, -0.92, 0.5, 0.16, 0.04);
    },
  },
  { // Armchair, lamp and knitting
    hooks: [[-0.5, -1.1], [0.5, -0.6]],
    draw: (pen, dress, things) => {
      pen.line(things.metal, 0.04, [0.72, 0], [0.72, -1.1]);
      pen.poly(things.brass, [[0.48, -1.0], [0.96, -1.0], [0.84, -1.32], [0.6, -1.32]]);
      pen.box(things.cloth2, -0.6, -1.12, 0.38, 1.06, [0.16, 0.12, 0.02, 0.02]);
      pen.box(things.cloth2, -0.58, -0.42, 0.92, 0.36, 0.06);
      pen.at(-0.08, 0, 1, (body) => drawPerson(body, { ...dress(0), style: 2, cap: 'none' }, { hip: [-0.1, -0.42], neck: [-0.08, -0.76], hands: [[0.24, -0.6], [0.2, -0.58]], feet: [[0.32, 0.02], [0.42, 0.02]], nod: 0.18 }, (p) => {
        p.line(things.metal, 0.03, [0.1, -0.52], [0.42, -0.72]);
        p.line(things.metal, 0.03, [0.14, -0.72], [0.46, -0.52]);
        p.box(things.red, 0.2, -0.62, 0.24, 0.5, 0.03);
        p.flat(things.paper, 0.2, -0.46, 0.24, 0.1);
      }));
      pen.box(light(pen.look, things.cloth2, 0.18), -0.52, -0.58, 0.62, 0.18, 0.08);
    },
  },
  { // A garden palm
    hooks: [[-0.32, -0.42], [0.32, -0.42]],
    draw: (pen, _, things) => {
      pen.limb(things.wood, [[0, -0.36], [0.06, -0.8], [0, -1.16]], [0.08, 0.06, 0.05]);
      for (let i = 0; i < 7; i++) {
        const a = Math.PI * (1.08 + (i / 6) * 0.84);
        const [cx, cy] = [Math.cos(a), Math.sin(a)];
        pen.limb(i % 2 ? things.leaf : deep(pen.look, things.leaf, 0.22), [[0, -1.16], [cx * 0.4, -1.16 + cy * 0.26], [cx * 0.78, -1.02 + cy * 0.14 + 0.1]], [0.04, 0.1, 0.015]);
      }
      pen.poly(things.red, [[-0.32, -0.44], [0.32, -0.44], [0.24, 0], [-0.24, 0]]);
      pen.box(things.red, -0.38, -0.52, 0.76, 0.14, 0.03);
    },
  },
  { // Penguin with goggles
    hooks: [[0, -0.76]],
    draw: (pen, _, things) => pen.at(0, 0, 1.24, (bird) => {
      drawPenguin(bird, pen.look.night ? things.hide : pen.look.ink, things.paper, things.brass, true);
      bird.line(things.red, 0.05, [-0.2, -0.9], [0.2, -0.9]);
      bird.ball(things.water, 0.12, -0.87, 0.08, 0.07);
      bird.line(things.red, 0.06, [-0.24, -0.62], [0.24, -0.3]);
      bird.line(things.red, 0.06, [0.24, -0.62], [-0.24, -0.3]);
    }),
  },
  { // Tea is ready
    hooks: [[0, -1.06]],
    draw: (pen, _, things) => {
      pen.limb(things.cloth, [[0.4, -0.42], [0.72, -0.56], [0.86, -0.86]], [0.13, 0.09, 0.06]);
      pen.stroke(deep(pen.look, things.cloth, 0.6), 0.15, (c) => c.ellipse(-0.58, -0.48, 0.22, 0.26, 0, 0, TAU));
      pen.stroke(things.cloth, 0.11, (c) => c.ellipse(-0.58, -0.48, 0.22, 0.26, 0, 0, TAU));
      pen.ball(things.cloth, 0, -0.44, 0.56, 0.46);
      pen.curve(things.paper, 0.06, [[-0.5, -0.32], [-0.25, -0.24], [0, -0.32], [0.25, -0.24], [0.5, -0.32]]);
      for (const x of [-0.26, 0, 0.26]) pen.ball(things.brass, x, -0.5, 0.08, 0.08, 0, 0.014);
      pen.ball(things.cloth, 0, -0.86, 0.32, 0.12);
      pen.ball(things.brass, 0, -1.0, 0.08);
      for (const x of [0.92, 1.02]) pen.curve(things.paper, 0.03, [[x, -0.98], [x + 0.08, -1.14], [x - 0.04, -1.28], [x + 0.06, -1.44]]);
    },
  },
  { // Snowman in a hurry
    hooks: [[-0.24, -0.98], [0.24, -0.98]],
    draw: (pen, _, things) => {
      pen.ball(things.paper, 0, -0.36, 0.44, 0.4);
      pen.ball(things.paper, 0, -0.9, 0.3, 0.28);
      for (const s of [-1, 1]) pen.limb(things.wood, [[s * 0.24, -0.96], [s * 0.62, -1.24]], [0.03, 0.022]);
      pen.ball(things.paper, 0, -1.3, 0.22);
      for (const dx of [-0.02, 0.12]) pen.disc(pen.look.ink, dx, -1.34, 0.026);
      pen.facet(things.brass, [0.06, -1.3], [0.34, -1.25], [0.06, -1.22]);
      pen.box(things.red, -0.23, -1.16, 0.46, 0.11, 0.05);
      pen.limb(things.red, [[-0.18, -1.1], [-0.5, -1.0], [-0.74, -1.12]], [0.05, 0.06, 0.05]);
      pen.box(things.cloth, -0.18, -1.72, 0.36, 0.28, 0.02);
      pen.box(things.cloth, -0.29, -1.48, 0.58, 0.08, 0.03);
      for (const y of [-0.96, -0.8, -0.5]) pen.disc(pen.look.ink, 0.04, y, 0.032);
    },
  },
  { // A present for somebody
    hooks: [[-0.46, -0.8], [0.46, -0.8]],
    draw: (pen, _, things) => {
      pen.box(things.red, -0.52, -0.72, 1.04, 0.72, 0.02);
      pen.box(things.brass, -0.1, -0.72, 0.2, 0.72, 0);
      pen.box(light(pen.look, things.red, 0.18), -0.6, -0.86, 1.2, 0.2, 0.02);
      pen.flat(things.brass, -0.1, -0.86, 0.2, 0.2);
      for (const s of [-1, 1]) pen.blob(things.brass, [[0, -0.88], [s * 0.18, -1.14], [s * 0.42, -1.12], [s * 0.34, -0.92]]);
      pen.ball(things.brass, 0, -0.92, 0.08);
      for (const [x, y] of [[-0.32, -0.5], [0.32, -0.42], [-0.28, -0.2], [0.34, -0.16]] as const) pen.disc(things.paper, x, y, 0.06);
    },
  },
  { // Cycling is just as fast up here
    hooks: [[-0.2, -0.9], [0.34, -0.8]],
    draw: (pen, dress, things) => {
      for (const x of [-0.44, 0.48]) {
        pen.arc(pen.look.night ? things.metal : pen.look.ink, 0.08, x, -0.3, 0.26, 0, TAU);
        for (let i = 0; i < 8; i++) pen.line(things.metal, 0.018, [x, -0.3], [x + Math.cos(i * 0.785) * 0.24, -0.3 + Math.sin(i * 0.785) * 0.24]);
      }
      for (const [a, b] of [[[-0.44, -0.3], [-0.18, -0.66]], [[-0.18, -0.66], [0.32, -0.66]], [[-0.18, -0.66], [0.02, -0.28]], [[0.02, -0.28], [0.32, -0.66]], [[-0.44, -0.3], [0.02, -0.28]], [[0.48, -0.3], [0.32, -0.82]], [[0.32, -0.82], [0.2, -0.86]]] as [Dot, Dot][]) pen.line(things.leaf, 0.06, a, b);
      pen.at(-0.2, -0.22, 0.98, (body) => drawPerson(body, dress(0), { hip: [0, -0.52], neck: [0.14, -0.82], hands: [[0.42, -0.68], [0.4, -0.64]], feet: [[0.12, 0.04], [0.3, -0.16]], mood: 'wow' }));
    },
  },
  { // First jump
    hooks: [[-0.04, -0.78], [0.06, -0.78]],
    draw: (pen, dress, things) => {
      const wear = dress(0);
      drawPerson(pen, { ...wear, cap: 'helmet', dress: 'trousers', low: wear.top }, hanging([[-0.34, -1.04], [0.36, -1.04]], { arms: [1, -1], feet: [[-0.26, -0.04], [0.24, -0.02]], mood: 'sing' }), (p) => {
        p.line(things.red, 0.05, [-0.06, -0.76], [0.06, -0.48]);
        p.line(things.red, 0.05, [0.07, -0.76], [-0.06, -0.48]);
        p.box(things.red, -0.2, -0.76, 0.14, 0.32, 0.04);
      });
    },
  },
  { // Dinner for one cat
    hooks: [[-0.36, -1.42], [0.36, -1.42]],
    draw: (pen, _, things) => {
      pen.box(things.metal, -0.44, -1.4, 0.88, 1.4, 0.08);
      pen.box(light(pen.look, things.metal, 0.6), -0.36, -1.32, 0.72, 1.18, 0.04);
      for (const y of [-0.94, -0.54]) pen.line(things.metal, 0.04, [-0.36, y], [0.36, y]);
      pen.ball(things.red, -0.18, -1.02, 0.1, 0.08);
      pen.ball(things.leaf, 0.12, -1.04, 0.14, 0.1);
      pen.box(things.brass, -0.3, -0.7, 0.22, 0.15, 0.01);
      pen.poly(things.paper, [[0.04, -0.56], [0.22, -0.56], [0.22, -0.78], [0.13, -0.86], [0.04, -0.78]]);
      pen.poly(things.metal, [[-0.44, -1.4], [-0.92, -1.52], [-0.92, 0.06], [-0.44, 0]]);
      pen.at(0.02, -0.12, 0.44, (cat) => drawCat(cat, things.brass, pen.look.ink, 'sit'));
    },
  },
  { // Dog with a scarf
    hooks: [[-0.3, -0.72], [0.24, -0.82]],
    draw: (pen, _, things) => {
      pen.at(0, 0, 1.24, (dog) => drawDog(dog, things.brass, pen.look.ink, things.red));
      pen.box(things.cloth, -0.36, -0.76, 0.6, 0.42, 0.05);
      pen.limb(things.red, [[0.4, -0.86], [0.02, -1.08], [-0.34, -1.0]], [0.06, 0.07, 0.04]);
    },
  },
  { // Three children on a swing seat
    hooks: [[-0.86, -0.3], [0.86, -0.3]],
    draw: (pen, dress, things) => {
      for (const [i, x] of [-0.52, 0, 0.52].entries()) pen.at(x, 0.12, 0.8, (body) => drawPerson(body, dress(i), { hip: [0, -0.46], neck: [0, -0.79], hands: [[-0.2, -0.6 - (i % 2) * 0.4], [0.2, -0.98 + (i % 2) * 0.36]], feet: [[0.02, -0.1], [0.2, -0.02]], arms: [-1, 1], mood: i % 2 ? 'wow' : 'sing' }), 0, i === 2);
      pen.box(things.wood, -0.9, -0.26, 1.8, 0.1, 0.02);
    },
  },
];

// ── Canopies: cloth in space, seen from a slant above. The radius is one. ─────────

/** Sine and cosine of the angle from which we look down */
const [FALL, RISE] = [0.72, 0.69];
const seen = (x: number, y: number, z: number): Dot => [x, y * FALL - z * RISE];
/** Where the ropes meet */
const KNOT: Dot = [0, 1.62];

interface Cloth {
  /** Colour of a panel and a ring of the canopy */
  paint: (panel: number, ring: number) => string;
  panels: number;
  rings: number;
  hole: number;
  /** Height of the dome */
  high: number;
  frill?: string;
  /** A slit all around that lets the air out */
  slit?: number;
}

/** Light from the upper left, from -1 to 1 */
const lit = (angle: number, slope: number) => (-Math.cos(angle) * 0.62 - Math.sin(angle) * 0.42) * slope;

function drawDome(pen: Pen, cloth: Cloth, spin: number) {
  const { look } = pen;
  const { paint, panels, rings, hole, high, frill, slit = -1 } = cloth;
  const turn = TAU / panels;
  const far = 1.36;
  /** A point on the cloth: along the seam from the hole (0) to the hem (1), and across a panel from 0 to 1 */
  const at = (panel: number, along: number, across: number): Dot => {
    const tilt = hole + along * (far - hole);
    const puff = Math.sin(across * Math.PI);
    const angle = spin + (panel + across) * turn;
    const r = Math.sin(tilt) * (1 + puff * 0.055 * along);
    return seen(Math.cos(angle) * r, Math.sin(angle) * r, high * Math.cos(tilt) + puff * 0.07 * along * (along > 0.98 ? 1.4 : 1));
  };
  const order = Array.from({ length: panels }, (_, i) => i).sort((a, b) => Math.sin(spin + (a + 0.5) * turn) - Math.sin(spin + (b + 0.5) * turn));
  const steps = [0, 0.5, 1];
  // The inside shows through the hole and the slit
  const inside = deep(look, paint(0, 0), 0.66);
  pen.form(inside, (c) => {
    for (let i = 0; i < panels; i++) c.lineTo(...at(i, 0.6, 0));
    c.closePath();
  }, 0);
  for (const panel of order) {
    const angle = spin + (panel + 0.5) * turn;
    if (frill) pen.form(frill, (c) => {
      c.moveTo(...at(panel, 0.97, 0));
      for (let k = 0; k <= 6; k++) {
        const [x, y] = at(panel, 1, k / 6);
        const out = k % 2 ? 0.13 : 0.08;
        c.lineTo(x * (1 + out * 0.8), y + out * 0.9);
      }
      c.lineTo(...at(panel, 0.97, 1));
      c.closePath();
    });
    for (let ring = 0; ring < rings; ring++) {
      if (ring === slit) continue;
      const [a, b] = [ring / rings, (ring + 1) / rings];
      const slope = (a + b) / 2;
      const color = paint(panel, ring);
      const shine = lit(angle, 0.35 + slope * 0.75);
      const base = shine > 0 ? light(look, color, shine * 0.42) : deep(look, color, -shine * 0.46);
      const patch = (c: Ctx, u0: number, u1: number) => {
        const across = steps.map((t) => mix(u0, u1, t));
        across.forEach((u, i) => (i ? c.lineTo(...at(panel, a, u)) : c.moveTo(...at(panel, a, u))));
        c.lineTo(...at(panel, (a + b) / 2, u1));
        for (let i = 4; i >= 0; i--) c.lineTo(...at(panel, b, mix(u0, u1, i / 4)));
        c.lineTo(...at(panel, (a + b) / 2, u0));
        c.closePath();
      };
      pen.form(base, (c) => patch(c, 0, 1), 0.012, deep(look, color, 0.5));
      // The side of the bulge that lies in the shade
      const dark = Math.cos(angle) > -0.2 ? [0.56, 1] : [0, 0.34];
      pen.form(deep(look, base, 0.14), (c) => patch(c, dark[0], dark[1]), 0);
    }
  }
  // Seams and the hem
  pen.stroke(deep(look, paint(1, rings - 1), 0.62), 0.016, (c) => {
    for (const panel of order) {
      if (Math.sin(spin + panel * turn) < -0.5) continue;
      c.moveTo(...at(panel, 0, 0));
      for (const t of [0.3, 0.6, 0.85, 1]) c.lineTo(...at(panel, t, 0));
    }
  });
  const ringPath = (along: number) => (c: Ctx) => {
    for (let i = 0; i <= panels * 3; i++) c.lineTo(...at(Math.floor(i / 3), along, (i % 3) / 3));
    c.closePath();
  };
  pen.form(inside, ringPath(0), 0.02);
}

/** A wing of air cells, bent over the load: `u` runs along it from -1 to 1 */
const onWing = (u: number, y: number, thick = 0): Dot => seen((Math.sin(u) / Math.sin(1)) * 1.36, y, Math.cos(u) * 1.05 - 0.59 + thick);

function drawWing(pen: Pen, colors: readonly string[], cells: number) {
  const { look } = pen;
  const at = onWing;
  const [back, front] = [-0.52, 0.5];
  for (let pass = 0; pass < 2; pass++) for (let i = 0; i < cells; i++) {
    const [u0, u1] = [(i / cells) * 2 - 1, ((i + 1) / cells) * 2 - 1];
    const um = (u0 + u1) / 2;
    const color = colors[i % colors.length];
    const shine = -um * 0.4;
    const top = shine > 0 ? light(look, color, shine) : deep(look, color, -shine);
    if (pass) {
      pen.form(top, (c) => {
        c.moveTo(...at(u0, back, 0.1));
        c.quadraticCurveTo(...at(um, back, 0.2), ...at(u1, back, 0.1));
        c.lineTo(...at(u1, front, 0.16));
        c.quadraticCurveTo(...at(um, front, 0.27), ...at(u0, front, 0.16));
        c.closePath();
      }, 0.014);
      pen.facet(deep(look, top, 0.13), at(mix(u0, u1, 0.6), back, 0.13), at(u1, back, 0.1), at(u1, front, 0.16), at(mix(u0, u1, 0.6), front, 0.21));
    } else {
      // The open mouths of the cells
      pen.poly(deep(look, color, 0.62), [at(u0, front, 0.16), at(u1, front, 0.16), at(u1, front + 0.03, -0.1), at(u0, front + 0.03, -0.1)], 0.014);
    }
  }
}

function drawParachute(pen: Pen, colors: readonly string[], paper: string, kind: number, spin: number, patches: readonly number[], load: (pen: Pen) => readonly Dot[], cord: string) {
  const [a, b, c] = colors;
  const { look } = pen;
  const cloths: readonly Cloth[] = [
    { paint: (i) => (i % 2 ? paper : a), panels: 14, rings: 3, hole: 0.16, high: 0.62 }, // Stripes
    { paint: (i, ring) => (patches[(i * 5 + ring * 3) % patches.length] < 0.36 ? [b, c, paper][(i + ring) % 3] : a), panels: 11, rings: 3, hole: 0.15, high: 0.6 }, // Patches
    { paint: (_, ring) => [b, paper, a, a][ring], panels: 12, rings: 4, hole: 0.17, high: 0.7, frill: paper }, // Frill
    { paint: (i, ring) => ((i + ring) % 2 ? b : a), panels: 14, rings: 4, hole: 0.18, high: 0.62 }, // Chequers
    { paint: (_, ring) => [a, paper, b, paper, a][ring], panels: 16, rings: 5, hole: 0.2, high: 0.58, slit: 3 }, // Rings with a slit
    { paint: (i, ring) => (ring === 0 ? paper : i % 3 === 0 ? b : i % 3 === 1 ? a : c), panels: 12, rings: 3, hole: 0.16, high: 0.74 }, // Beach ball
    { paint: (i, ring) => (ring < 2 && (i % 2 === 0 || ring === 0) ? paper : a), panels: 16, rings: 4, hole: 0.14, high: 0.64 }, // A flower on top
    { paint: (i, ring) => ((i + ring) % 4 < 2 ? c : (i + ring) % 4 === 2 ? paper : a), panels: 16, rings: 5, hole: 0.15, high: 0.68 }, // A swirl
  ];
  const wing = kind >= cloths.length;
  // Ropes and load hang behind the cloth
  const knots: readonly Dot[] = wing ? [-0.97, -0.7, -0.42, -0.14, 0.14, 0.42, 0.7, 0.97].map((u) => onWing(u, 0.5, -0.06)) : Array.from({ length: 9 }, (_, i): Dot => {
    const angle = 0.12 + (i / 8) * (Math.PI - 0.24);
    return seen(Math.cos(angle) * 0.97, Math.sin(angle) * 0.97, cloths[kind].high * 0.2);
  });
  const hooks = load(pen);
  for (const knot of knots) pen.line(cord, 0.014, knot, KNOT);
  for (const hook of hooks) pen.line(cord, 0.026, KNOT, hook);
  pen.ball(look.night ? paper : look.ink, KNOT[0], KNOT[1], 0.035);
  if (wing) drawWing(pen, kind === cloths.length ? [a, paper] : [a, b, c], kind === cloths.length ? 9 : 7);
  else drawDome(pen, cloths[kind], spin);
}
const CANOPIES = 10;
/** Room for one parachute in the layout, for the two sizes that carry something */
const HERO = 0.222;
const HELPER = 0.15;

// ── The country far below ─────────

function drawCountry(pen: Pen, look: Look, halfX: number, halfY: number, placeAt: (...place: number[]) => Rand, things: Things) {
  const { bg, night, single } = look;
  const haze = night ? toned(look, near(look, 215, 0.2), 0.16) : lerpColor(bg, near(look, 170, 0.76), single ? 0.1 : 0.4);
  // The air in between takes most of the colour away
  const land = (color: string, level: number) => lerpColor(night ? toned(look, lerpColor(bg, color, 0.5), 0.13 + level * 0.1) : lerpColor(bg, toned(look, color, 0.62 + level * 0.14), single ? 0.42 : 0.72), haze, night ? 0.3 : 0.36);
  const size = 1.5;
  const lean = 0.3;
  const corner = (i: number, j: number): Dot => {
    const [a, b] = rolls(placeAt(1, i, j), 2);
    const [x, y] = [(i + (a - 0.5) * 0.5) * size, (j + (b - 0.5) * 0.5) * size * 0.82];
    return [x * Math.cos(lean) - y * Math.sin(lean), x * Math.sin(lean) * 0.8 + y * Math.cos(lean)];
  };
  const reach = Math.ceil((halfX + halfY) / size) + 3;
  const greens = [near(look, 120, 0.6), near(look, 60, 0.7), near(look, 150, 0.6), near(look, 100, 0.7), near(look, 45, 0.7)];
  const hedge = land(near(look, 135, 0.5), -1.2);
  for (let j = -reach; j <= reach; j++) for (let i = -reach; i <= reach; i++) {
    const [middleX, middleY] = [(i + 0.5) * size, (j + 0.5) * size * 0.82];
    const [mx, my] = [middleX * Math.cos(lean) - middleY * Math.sin(lean), middleX * Math.sin(lean) * 0.8 + middleY * Math.cos(lean)];
    if (Math.abs(mx) > halfX + size * 1.3 || Math.abs(my) > halfY + size * 1.3) continue;
    const [hue, level, kind, extra, more] = rolls(placeAt(2, i, j), 5);
    const quad = [corner(i, j), corner(i + 1, j), corner(i + 1, j + 1), corner(i, j + 1)];
    const field = land(pick(greens, hue), level);
    const at = (u: number, v: number) => between(between(quad[0], quad[1], u), between(quad[3], quad[2], u), v);
    pen.form(field, (c) => {
      quad.forEach((point) => c.lineTo(...point));
      c.closePath();
    }, 0.05, hedge);
    if (kind < 0.5 && pen.pixel > 18) pen.stroke(deep(look, field, night ? 0.24 : 0.1), 0.025, (c) => { // Furrows
      for (let k = 1; k < 9; k++) {
        c.moveTo(...(extra < 0.5 ? at(k / 9, 0.05) : at(0.05, k / 9)));
        c.lineTo(...(extra < 0.5 ? at(k / 9, 0.95) : at(0.95, k / 9)));
      }
    });
    else if (kind < 0.66) for (let k = 0; k < 7; k++) { // An orchard
      const [x, y] = at(0.18 + (k % 3) * 0.3, 0.2 + Math.floor(k / 3) * 0.3);
      pen.disc(deep(look, field, 0.3), x + 0.03, y + 0.03, 0.085);
      pen.disc(land(near(look, 135, 0.5), -0.4), x, y, 0.08);
    }
    else if (kind < 0.8) { // A farm
      const [x, y] = at(0.35 + extra * 0.3, 0.35 + more * 0.3);
      const roof = land(near(look, 8, 0.5), -0.8);
      pen.at(x, y, 1, (farm) => {
        farm.flat(deep(look, field, 0.24), -0.14, -0.06, 0.44, 0.28);
        farm.flat(roof, -0.2, -0.13, 0.4, 0.13);
        farm.flat(deep(look, roof, 0.18), -0.2, 0, 0.4, 0.13);
        farm.flat(light(look, roof, 0.16), 0.26, -0.22, 0.12, 0.34);
      }, lean + (extra - 0.5) * 0.6);
      for (const dx of [-0.42, -0.34]) pen.disc(hedge, x + dx, y + 0.12 + dx * 0.4, 0.08);
    }
  }
  // A river and a road
  const river: Dot[] = [];
  const road: Dot[] = [];
  for (let x = -halfX - 3; x <= halfX + 3; x += 1.6) {
    const k = Math.round(x / 1.6);
    river.push([k * 1.6, 1.4 + Math.sin(k * 0.62) * 0.9 + placeAt(3, k)() * 0.8]);
    road.push([k * 1.6, -2.4 - k * 0.32 + placeAt(4, k)() * 0.4]);
  }
  const water = land(near(look, 205, 0.6), night ? 1.4 : -0.3);
  pen.curve(hedge, 0.42, river);
  pen.curve(water, 0.34, river);
  pen.curve(land(things.paper, 1.4), 0.09, road);
}

// scheme-mode: semantic — bg tints the country far below, foregrounds for cloth and loads
export const parachuteDropCanopies: PatternGenerator = {
  name: 'parachute-drop-canopies',
  displayName: 'Parachute Drop Canopies',
  description:
    'The sky seen from above, full of round parachutes with bulging panels, seams and a hole in the middle: striped, patched, frilled and square ones carry cows, letters, a picnic, a tuba, a bath and a cake towards small fields far below.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const canopySize = getParam(options, paramDefs, 'canopySize');
    const crowd = getParam(options, paramDefs, 'crowd');
    const windDrift = getParam(options, paramDefs, 'windDrift');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.1, 17);
    const [firstHue, firstLoad, firstKind, windRoll] = rolls(forkRand(rand), 4);
    const placeAt = forkPlaces(rand);
    const side = windRoll < 0.5 ? -1 : 1;
    // The layout works in shares of ten units, whatever the size of the picture
    const plane = { width, height, granularity: Math.min(width, height) / (unit * 10) };
    const items = tossLayout(rand, {
      ...plane,
      tiers: [
        { radius: HERO * canopySize, jitter: 0.08, fill: 0.55 + crowd * 0.45 },
        { radius: HELPER * canopySize, jitter: 0.1, fill: crowd },
        { radius: 0.058, jitter: 0.2, fill: crowd * 0.55 * clamp((unit - 18) / 34, 0.2, 1) }, // Small pictures need fewer of the small ones
      ],
      gap: 0.004,
    });
    const clouds = tossLayout(rand, { ...plane, tiers: [{ radius: 0.17, jitter: 0.4, fill: 0.42 }], gap: 0.05 });

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.02);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const colors = single ? [look.brights[0], look.brights[1], toned(look, look.brights[0], 0.26)] : look.brights;
    const things: Things = {
      wood: near(look, 28, night ? 0.54 : 0.44),
      metal: toned(look, lerpColor(near(look, 215, 0.6), pale, 0.4), 0.64),
      brass: near(look, 45, night ? 0.78 : 0.72),
      leaf: near(look, 135, night ? 0.56 : 0.4),
      red: near(look, 6, single ? 0.3 : 0.46),
      paper: toned(look, pale, night ? 0.95 : 0.99),
      water: near(look, 205, 0.5),
      cloth: near(look, 215, night ? 0.52 : 0.4),
      cloth2: near(look, 300, night ? 0.56 : 0.46),
      hide: toned(look, near(look, 230, 0.4), 0.42),
      blush: near(look, 350, 0.74),
    };
    drawCountry(pen, look, halfX, halfY, placeAt, things);

    const cloth = colors.map((color) => toned(look, color, night ? 0.56 : single ? 0.36 : 0.46));
    const cord = night ? light(look, bg, 0.7) : deep(look, bg, 0.72);
    const inUnits = <T extends { x: number; y: number; r: number }>(item: T) => ({ x: (item.x - width / 2) / unit, y: (item.y - height / 2) / unit, r: item.r / unit });

    // Shadows lie on the fields, small and far away from what casts them
    const shade = withAlpha(ink, night ? 0.5 : 0.24);
    for (const item of items) {
      const { x, y, r } = inUnits(item);
      const fall = 0.9 + r * 0.72;
      pen.disc(shade, x + fall * 1.1, y + fall * 1.35, r * 0.34, r * 0.24);
      pen.disc(shade, x + fall * 1.1 + r * 0.12, y + fall * 1.35 + r * 0.34, r * 0.09, r * 0.06);
    }
    const streak = night ? withAlpha(light(look, bg, 0.6), 0.4) : withAlpha(pale, 0.85);
    for (const item of clouds) {
      const { x, y, r } = inUnits(item);
      const puff = night ? light(look, bg, 0.26) : light(look, bg, 0.8);
      ctx.globalAlpha = 0.72;
      pen.form(puff, (c) => {
        for (const [dx, dy, k] of [[-0.8, 0.1, 0.4], [-0.3, -0.12, 0.55], [0.3, 0, 0.6], [0.85, 0.12, 0.36]]) {
          c.moveTo(x + dx * r + k * r, y + dy * r);
          c.ellipse(x + dx * r, y + dy * r, k * r, k * r * 0.62, 0, 0, TAU);
        }
      }, 0);
      ctx.globalAlpha = 1;
      if (windDrift > 0.05) for (const k of [0, 1, 2]) {
        const from = x - side * r * (1.1 + k * 0.2);
        const long = (0.5 + windDrift * 2.4) * (1 - k * 0.22);
        const line = y + r * (0.4 + k * 0.26);
        pen.curve(streak, 0.05, [[from, line], [from - side * long * 0.5, line - 0.1], [from - side * long, line + 0.05]]);
      }
    }

    // The closer to us, the larger. What hangs under one may cover the cloth of the next.
    for (const item of [...items].sort((a, b) => b.tier - a.tier || b.y - a.y)) {
      const { x, y, r } = inUnits(item);
      const [spin, kindRoll, loadRoll, hue, swing] = rolls(item.rand, 5);
      const [wearA, wearB, wearC] = [0, 1, 2].map(() => outfitOf(look, forkRand(item.rand), bg, ['none', 'cap', 'scarf', 'none', 'band', 'none']));
      const patches = rolls(item.rand, 11);
      const first = Math.floor(hue * cloth.length) + Math.floor(firstHue * 7);
      const three = [0, 1, 2].map((k) => cloth[wrap(first + k * 2 + (cloth.length % 2 ? 0 : k > 1 ? 1 : 0), cloth.length)]);
      const [main] = three;
      const trio = [main, distinct(main, [three[1], ...cloth, things.brass], 80), distinct(main, [three[2], ...cloth, things.paper], 80)];
      const lean = side * windDrift * 0.42 + (swing - 0.5) * 0.24;
      const far = item.tier === 2;
      // Neighbours in the layout never carry the same thing
      const cell = 2 * (item.tier ? HELPER : HERO) * canopySize + 0.004;
      const [column, row] = [Math.round(x / 10 / cell), Math.round(y / 10 / cell)];
      const kind = item.tier ? Math.floor(kindRoll * CANOPIES) : wrap(column * 3 + row * 2 + Math.floor(firstKind * CANOPIES), CANOPIES);
      const index = wrap(column * 5 + row * 7 + item.tier * 9 + Math.floor(firstLoad * LOADS.length), LOADS.length);
      const size = r * (far ? 0.82 : 0.76);
      // One canopy radius carries loads of about its own size
      const loadSize = (item.tier ? 0.82 : 0.78) * (0.96 + loadRoll * 0.08);
      pen.at(x, y - r * 0.32, size, (chute) => drawParachute(chute, trio, things.paper, kind, spin * 0.4, patches, (under) => {
        const { hooks, draw } = LOADS[index];
        const top = Math.min(...hooks.map(([, hy]) => hy));
        const foot = KNOT[1] + 0.14 - Math.max(-1.12, top) * loadSize;
        if (far) {
          under.box(things.wood, -0.24, KNOT[1] + 0.1, 0.48, 0.4, 0.02);
          under.line(things.red, 0.07, [0, KNOT[1] + 0.12], [0, KNOT[1] + 0.48]);
          return [[-0.2, KNOT[1] + 0.12], [0.2, KNOT[1] + 0.12]];
        }
        under.at(0, foot, loadSize, (spot) => draw(spot, (k) => [wearA, wearB, wearC][k], things), -lean * 0.4, swing < 0.5, 0.026);
        return hooks.map(([hx, hy]): Dot => [hx * loadSize * (swing < 0.5 ? -1 : 1), foot + hy * loadSize]);
      }, cord), lean, false, 0.02);
    }
    ctx.restore();
  },
};
