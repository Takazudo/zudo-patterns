import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'lockSize', label: 'Lock Size', min: 0.85, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'waterLevel', label: 'Water Level (empty to full chambers)', min: 0, max: 1, step: 0.05, defaultValue: 0.6 },
  { type: 'slider', key: 'boats', label: 'Boats and People', min: 0.3, max: 1, step: 0.05, defaultValue: 0.85 },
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

interface Things {
  water: string;
  foam: string;
  stone: string;
  path: string;
  grass: string;
  leaf: string;
  wood: string;
  white: string;
  red: string;
  blue: string;
  gold: string;
  green: string;
  plum: string;
  coal: string;
  glass: string;
}

// ── Seen from a slant: u runs uphill to the upper right, v to the lower right, z is up ─────────

const ACROSS = 0.86;
const DOWN = 0.44;
const slant = (u: number, v: number, z = 0): Dot => [(u + v) * ACROSS, (v - u) * DOWN - z];

/** Builds things from blocks. `way` is 1 for things that look uphill and -1 for downhill. */
class Site {
  constructor(
    readonly pen: Pen,
    readonly way: 1 | -1 = 1,
  ) {}
  p(u: number, v: number, z = 0): Dot {
    return slant(u * this.way, v, z);
  }
  /** A block over a convex outline. Only the sides that can be seen are drawn. */
  block(foot: readonly Dot[], z0: number, z1: number, color: string, top = light(this.pen.look, color, 0.24), rim?: number) {
    const { pen, way } = this;
    const { look } = pen;
    const spots = foot.map(([u, v]): Dot => [u * way, v]);
    const area = spots.reduce((sum, [u, v], i) => {
      const [u2, v2] = spots[(i + 1) % spots.length];
      return sum + u * v2 - u2 * v;
    }, 0);
    spots.forEach(([u, v], i) => {
      const [u2, v2] = spots[(i + 1) % spots.length];
      const [nu, nv] = [(v2 - v) * Math.sign(area), (u - u2) * Math.sign(area)];
      if (nv - nu <= 0.001) return;
      const shade = (nv / Math.hypot(nu, nv) + 1) / 2;
      pen.poly(shade > 0.6 ? deep(look, color, (shade - 0.5) * 0.5) : color, [slant(u, v, z1), slant(u2, v2, z1), slant(u2, v2, z0), slant(u, v, z0)], rim);
    });
    pen.poly(top, spots.map(([u, v]) => slant(u, v, z1)), rim);
  }
  box(u0: number, v0: number, u1: number, v1: number, z0: number, z1: number, color: string, top?: string, rim?: number) {
    this.block([[u0, v0], [u1, v0], [u1, v1], [u0, v1]], z0, z1, color, top, rim);
  }
  /** A flat patch on the long side that looks to the viewer */
  patch(color: string, v: number, u0: number, u1: number, z0: number, z1: number, rim?: number) {
    this.pen.poly(color, [this.p(u0, v, z1), this.p(u1, v, z1), this.p(u1, v, z0), this.p(u0, v, z0)], rim);
  }
  /** Flat on the ground or on a deck */
  mat(color: string, u0: number, v0: number, u1: number, v1: number, z = 0, rim = 0) {
    this.pen.poly(color, [this.p(u0, v0, z), this.p(u1, v0, z), this.p(u1, v1, z), this.p(u0, v1, z)], rim);
  }
  bar(color: string, width: number, ...points: (readonly [number, number, number])[]) {
    this.pen.line(color, width, ...points.map(([u, v, z]) => this.p(u, v, z)));
  }
  /** Somebody or something flat that stands there */
  stand(u: number, v: number, z: number, size: number, draw: (pen: Pen) => void, mirror = false) {
    this.pen.at(...this.p(u, v, z), size, draw, 0, mirror !== this.way < 0);
  }
  pot(color: string, u: number, v: number, z: number, size: number, bloom: string, leaf: string) {
    this.stand(u, v, z, size, (pen) => {
      pen.poly(color, [[-0.2, -0.34], [0.2, -0.34], [0.13, 0], [-0.13, 0]], 0.05);
      pen.ball(leaf, 0, -0.5, 0.3, 0.24, 0, 0.05);
      for (const [x, y] of [[-0.18, -0.6], [0.02, -0.74], [0.2, -0.56], [0, -0.48]]) pen.ball(bloom, x, y, 0.11, 0.11, 0, 0.03);
    });
  }
}

// ── People in the usual poses ─────────

const POSES = {
  stand: { hip: [0, -0.45], neck: [0.01, -0.78], hands: [[0.14, -0.44], [-0.1, -0.42]], feet: [[-0.09, 0], [0.09, 0]] },
  walk: { hip: [0, -0.45], neck: [0.04, -0.77], hands: [[0.2, -0.48], [-0.14, -0.46]], feet: [[-0.18, -0.02], [0.17, 0]] },
  wave: { hip: [0, -0.45], neck: [0, -0.78], hands: [[0.14, -0.44], [0.26, -1.04]], feet: [[-0.09, 0], [0.09, 0]], nod: -0.1 },
  carry: { hip: [0, -0.45], neck: [0.02, -0.78], hands: [[0.24, -0.56], [0.28, -0.52]], feet: [[-0.09, 0], [0.09, 0]] },
  push: { hip: [-0.16, -0.43], neck: [0.08, -0.72], hands: [[0.36, -0.58], [0.34, -0.5]], feet: [[-0.42, 0], [-0.08, 0]], nod: 0.12, mood: 'grim' },
  sit: { hip: [0, -0.1], neck: [0.0, -0.44], hands: [[0.22, -0.28], [0.26, -0.22]], feet: [[0.24, 0.26], [0.16, 0.28]] },
  row: { hip: [0, -0.14], neck: [0.1, -0.47], hands: [[0.36, -0.3], [0.36, -0.26]], feet: [[0.34, 0], [0.3, 0.02]] },
} as const satisfies Record<string, Pose>;

const smoke = (pen: Pen, color: string, x: number, y: number, size: number) => {
  for (const [dx, dy, r] of [[0.08, -0.16, 0.13], [0.24, -0.4, 0.18], [0.5, -0.62, 0.24]]) pen.ball(color, x + dx * size, y + dy * size, r * size, r * size * 0.86, 0, 0.016);
};

// ── Boats, on the water around their own middle. The bow is at +u. ─────────

const hullOf = (half: number, w: number, bow = 0.6): Dot[] => [[half, 0], [half - bow * 0.4, w * 0.3], [half - bow, w / 2], [-half + 0.22, w / 2], [-half, w * 0.28], [-half, -w * 0.28], [-half + 0.22, -w / 2], [half - bow, -w / 2], [half - bow * 0.4, -w * 0.3]];

function hull(site: Site, color: string, trim: string, half: number, w: number, high: number, bow = 0.6, deck?: string) {
  const { pen } = site;
  const foot = hullOf(half, w, bow);
  pen.poly(withAlpha(pen.look.pale, 0.55), hullOf(half + 0.1, w + 0.22, bow).map(([u, v]) => site.p(u, v, 0)), 0);
  site.block(foot, 0, high, color, deck ?? light(pen.look, color, 0.3));
  pen.line(trim, 0.07, ...hullOf(half, w, bow).slice(0, 5).map(([u, v]) => site.p(u, v, high - 0.06)));
}

type Boat = (site: Site, things: Things, wears: readonly Outfit[], roll: number) => void;

const hollow = (site: Site, half: number, w: number, z: number, color: string, bow = 0.6) => site.pen.poly(color, hullOf(half - 0.12, w - 0.24, bow).map(([u, v]) => site.p(u, v, z)), 0.012);

function narrowBoat(site: Site, things: Things, wears: readonly Outfit[], roll: number, half: number) {
  const { pen } = site;
  const [paint, panel] = roll < 0.34 ? [things.red, things.green] : roll < 0.67 ? [things.blue, things.red] : [things.green, things.plum];
  hull(site, things.coal, things.gold, half, 1.16, 0.34, 0.8, things.wood);
  const [from, to] = [-half + 0.95, half - 0.95];
  site.box(from, -0.42, to, 0.42, 0.34, 0.98, paint, light(pen.look, paint, 0.16));
  site.patch(panel, 0.42, from + 0.12, to - 0.12, 0.44, 0.88, 0.012);
  const count = Math.max(2, Math.floor((to - from) / 0.6));
  for (let i = 0; i < count; i++) {
    const u = mix(from + 0.4, to - 0.4, i / (count - 1));
    const [x, y] = site.p(u, 0.42, 0.67);
    pen.ball(things.gold, x, y, 0.145, 0.165);
    pen.ball(i % 3 === 1 ? things.white : things.glass, x, y, 0.1, 0.12, 0, 0);
    if (i % 3 === 1) pen.facet(things.red, [x - 0.1, y - 0.06], [x + 0.02, y - 0.11], [x - 0.08, y + 0.08]);
  }
  // Pots, a chimney and a cat live on the roof
  const [cx, cy] = site.p(to - 0.5, 0, 0.98);
  pen.box(things.coal, cx - 0.08, cy - 0.42, 0.16, 0.44, 0.02);
  pen.box(things.gold, cx - 0.1, cy - 0.3, 0.2, 0.06, 0.01);
  smoke(pen, things.white, cx, cy - 0.42, 0.8);
  for (let i = 0; i < count - 1; i++) site.pot(things.red, mix(from + 0.35, to - 1.1, i / Math.max(1, count - 2)), i % 2 ? 0.16 : -0.14, 0.98, 0.62, [things.gold, things.white, things.red][i % 3], things.leaf);
  if (half > 3) site.stand(0.4, 0, 0.98, 0.5, (cat) => drawCat(cat, things.white, things.coal, 'sleep'));
  site.bar(things.wood, 0.06, [-half + 0.06, 0, 0.62], [-half + 0.5, 0.1, 0.66]);
  site.stand(-half + 0.52, 0.02, 0.34, 0.95, (man) => drawPerson(man, wears[0], POSES.carry), false);
  if (half > 3) site.stand(half - 0.62, 0, 0.34, 0.95, (man) => drawPerson(man, wears[1], POSES.wave));
}

const BOATS: readonly Boat[] = [
  (site, things, wears, roll) => narrowBoat(site, things, wears, roll, 2.05),
  // A house with flower pots
  (site, things, wears, roll) => {
    const { pen } = site;
    const { look } = pen;
    const wall = roll < 0.5 ? things.white : things.gold;
    hull(site, things.blue, things.white, 1.9, 1.74, 0.36, 0.5, things.wood);
    site.box(-1.2, -0.6, 0.86, 0.5, 0.36, 1.12, wall);
    for (const u of [-0.9, 0.24]) {
      site.patch(things.glass, 0.5, u, u + 0.42, 0.62, 1.0);
      site.patch(things.red, 0.5, u + 0.02, u + 0.12, 0.64, 0.98, 0);
      site.patch(things.red, 0.5, u + 0.3, u + 0.4, 0.64, 0.98, 0);
      site.box(u - 0.04, 0.5, u + 0.46, 0.62, 0.5, 0.6, things.wood);
      for (let i = 0; i < 4; i++) pen.disc(i % 2 ? things.gold : things.red, ...site.p(u + 0.04 + i * 0.12, 0.58, 0.66), 0.065);
    }
    site.patch(things.green, 0.5, -0.32, 0.04, 0.38, 0.98);
    pen.disc(things.gold, ...site.p(-0.02, 0.5, 0.66), 0.03);
    // Gable roof
    const [e0, e1] = [-1.36, 1.02];
    const ridge = 1.72;
    const [near0, near1, top0, top1] = [site.p(e0, 0.64, 1.06), site.p(e1, 0.64, 1.06), site.p(e0, -0.05, ridge), site.p(e1, -0.05, ridge)];
    const back = site.p(site.way > 0 ? e0 : e1, -0.74, 1.06);
    const [frontNear, frontTop] = site.way > 0 ? [near0, top0] : [near1, top1];
    pen.poly(wall, [frontNear, frontTop, back]);
    pen.poly(things.red, [near0, near1, top1, top0]);
    for (let i = 1; i < 4; i++) pen.line(deep(look, things.red, 0.3), 0.025, between(near0, top0, i / 4), between(near1, top1, i / 4));
    for (let i = 1; i < 8; i++) pen.line(deep(look, things.red, 0.3), 0.018, between(near0, near1, i / 8), between(top0, top1, i / 8));
    const [cx, cy] = site.p(0.5, -0.05, ridge);
    pen.box(things.stone, cx - 0.1, cy - 0.28, 0.2, 0.36, 0.02);
    smoke(pen, things.white, cx, cy - 0.28, 0.8);
    for (const [u, v] of [[1.2, 0.5], [1.34, 0.1], [-1.5, 0.52]]) site.pot(things.red, u, v, 0.36, 0.7, u > 1.3 ? things.gold : things.red, things.leaf);
    site.stand(1.3, -0.3, 0.36, 0.9, (man) => drawPerson(man, wears[0], POSES.carry, (p) => {
      p.box(things.green, 0.24, -0.62, 0.2, 0.18, 0.03);
      p.line(things.green, 0.04, [0.42, -0.5], [0.58, -0.62]);
      for (const x of [0.6, 0.66, 0.72]) p.line(things.water, 0.02, [x, -0.6], [x + 0.03, -0.42]);
    }));
  },
  // A rowing boat with a dog that gives orders
  (site, things, wears, roll) => {
    hull(site, roll < 0.5 ? things.red : things.gold, things.white, 1.35, 1.1, 0.36, 0.8);
    hollow(site, 1.35, 1.1, 0.3, things.wood, 0.8);
    site.box(-0.5, -0.4, -0.3, 0.4, 0.3, 0.36, things.gold);
    site.stand(-0.95, 0, 0.3, 0.9, (man) => drawPerson(man, wears[1], { ...POSES.sit, feet: [[0.28, 0], [0.22, 0.02]] }));
    site.stand(-0.1, 0, 0.32, 0.92, (man) => drawPerson(man, wears[0], POSES.row), true);
    for (const v of [-0.55, 0.55]) {
      site.bar(things.wood, 0.05, [-0.25, v * 0.5, 0.6], [0.34, v * 2.0, 0.06]);
      site.pen.ball(things.wood, ...site.p(0.36, v * 2.1, 0.04), 0.13, 0.06, 0.4);
    }
    site.stand(0.78, 0, 0.32, 0.62, (dog) => drawDog(dog, things.white, things.coal, things.red, true));
  },
  // A sailing boat
  (site, things, wears, roll) => {
    const { pen } = site;
    hull(site, things.white, things.red, 1.45, 1.14, 0.38, 0.9, things.wood);
    hollow(site, 0.8, 0.9, 0.38, deep(pen.look, things.wood, 0.3), 0.3);
    site.stand(-0.82, 0, 0.38, 0.88, (man) => drawPerson(man, wears[0], POSES.carry));
    const [foot, top] = [site.p(0.2, 0, 0.38), site.p(0.2, 0, 2.9)];
    pen.line(things.wood, 0.075, foot, top);
    const cloth = roll < 0.5 ? things.gold : things.red;
    const sail = (c: Ctx) => {
      c.moveTo(top[0], top[1] + 0.1);
      const end = site.p(-0.96, 0, 0.94);
      c.quadraticCurveTo(mix(top[0], end[0], 0.9), mix(top[1], end[1], 0.44), ...end);
      c.lineTo(...site.p(0.18, 0, 0.86));
      c.closePath();
    };
    pen.form(cloth, sail);
    pen.clip(sail, () => {
      for (const z of [1.25, 1.95]) pen.poly(things.white, [site.p(-1.4, 0, z), site.p(0.4, 0, z), site.p(0.4, 0, z + 0.32), site.p(-1.4, 0, z + 0.32)], 0);
    });
    pen.poly(things.blue, [[top[0] + 0.02, top[1] + 0.3], site.p(1.3, 0, 0.44), site.p(0.3, 0, 0.78)]);
    pen.facet(things.red, top, [top[0] - 0.4, top[1] + 0.09], [top[0], top[1] + 0.2]);
  },
  // A tug with a loud funnel
  (site, things, wears, roll) => {
    const { pen } = site;
    hull(site, things.red, things.white, 1.6, 1.36, 0.5, 0.8, things.wood);
    for (const u of [-1.1, -0.45, 0.2]) {
      const [x, y] = site.p(u, 0.7, 0.28);
      pen.ball(things.coal, x, y, 0.15, 0.19);
      pen.ball(things.stone, x, y, 0.06, 0.09, 0, 0);
    }
    site.box(-0.1, -0.42, 0.82, 0.42, 0.5, 1.3, things.white);
    site.patch(things.glass, 0.42, 0.04, 0.68, 0.86, 1.18);
    site.box(-0.2, -0.52, 0.94, 0.52, 1.3, 1.38, things.blue);
    const [x, y] = site.p(-0.62, 0, 0.5);
    pen.box(things.gold, x - 0.24, y - 1.24, 0.48, 1.26, [0.04, 0.04, 0.1, 0.1]);
    pen.flat(things.coal, x - 0.24, y - 1.24, 0.48, 0.2);
    pen.flat(things.red, x - 0.24, y - 0.86, 0.48, 0.16);
    smoke(pen, things.white, x, y - 1.24, 1.3);
    site.stand(-1.2, 0, 0.5, 0.9, (man) => drawPerson(man, wears[0], roll < 0.5 ? POSES.wave : POSES.carry));
  },
  // A barge with cheese and melons
  (site, things, wears, roll) => {
    const { pen } = site;
    hull(site, things.green, things.gold, 1.95, 1.4, 0.44, 0.6, things.wood);
    site.box(-0.95, -0.5, 1.15, 0.5, 0.44, 0.62, things.wood, deep(pen.look, things.wood, 0.4));
    for (let row = 0; row < 3; row++) for (let i = 0; i < 6 - row; i++) {
      const [x, y] = site.p(-0.74 + i * 0.34 + row * 0.17, -0.12 + row * 0.1, 0.68 + row * 0.24);
      const cheese = roll < 0.5;
      pen.ball(cheese ? ((i + row) % 3 ? things.gold : things.red) : things.green, x, y, 0.23, cheese ? 0.17 : 0.2);
      if (cheese) pen.disc(things.white, x + 0.02, y - 0.05, 0.1, 0.055);
      else pen.curve(things.leaf, 0.04, [[x - 0.08, y - 0.16], [x - 0.02, y], [x - 0.08, y + 0.15]]);
    }
    site.stand(-1.45, 0, 0.44, 0.95, (man) => drawPerson(man, wears[0], POSES.carry, (p) => p.line(things.wood, 0.045, [0.4, -1.3], [0.14, 0.3])));
    site.stand(1.42, 0, 0.44, 0.5, (cat) => drawCat(cat, things.coal, things.white, 'sit'));
  },
  // The swan for two
  (site, things, wears) => {
    const { pen } = site;
    pen.disc(withAlpha(pen.look.pale, 0.5), ...site.p(0, 0, 0), 1.35, 0.72);
    const body = (dy: number): Dot[] => [site.p(1.15, 0, 0.3 + dy), site.p(0.5, 0.62, 0.2 + dy), site.p(-0.7, 0.62, 0.2 + dy), site.p(-1.35, 0, 0.75 + dy), site.p(-0.7, -0.62, 0.3 + dy), site.p(0.5, -0.62, 0.3 + dy)];
    pen.blob(things.white, [site.p(1.15, 0, 0.5), site.p(0.75, 0.6, 0.12), site.p(-0.7, 0.66, 0.05), site.p(-1.45, 0.1, 0.85), site.p(-0.8, -0.6, 0.6), site.p(0.6, -0.6, 0.6)]);
    pen.blob(things.red, body(0.24).map(([x, y]): Dot => [x * 0.6, y * 0.6 - 0.18]));
    wears.slice(0, 2).forEach((wear, i) => site.stand(-0.1 - i * 0.12, -0.24 + i * 0.44, 0.42, 0.9, (man) => drawPerson(man, wear, { ...POSES.sit, feet: [[0.3, 0.02], [0.24, 0.04]] })));
    pen.blob(things.white, [site.p(0.5, 0.62, 0.55), site.p(-0.3, 0.72, 0.66), site.p(-1.3, 0.55, 0.92), site.p(-0.7, 0.68, 0.28), site.p(0.3, 0.7, 0.1)]);
    const [nx, ny] = site.p(0.95, 0, 0.4);
    const s = site.way;
    pen.limb(things.white, [[nx, ny], [nx + 0.26 * s, ny - 0.62], [nx - 0.06 * s, ny - 1.18], [nx + 0.22 * s, ny - 1.5]], [0.24, 0.13, 0.12, 0.17]);
    pen.facet(things.gold, [nx + 0.34 * s, ny - 1.6], [nx + 0.68 * s, ny - 1.4], [nx + 0.3 * s, ny - 1.38]);
    pen.disc(things.coal, nx + 0.27 * s, ny - 1.55, 0.04);
  },
  // A raft with a tent
  (site, things, wears, roll) => {
    const { pen } = site;
    for (let i = 0; i < 6; i++) site.box(-1.4 + (i % 2) * 0.12, -0.66 + i * 0.22, 1.35 - (i % 3) * 0.1, -0.45 + i * 0.22, 0, 0.2, things.wood);
    for (const u of [-1.0, 0.95]) site.bar(things.white, 0.06, [u, -0.66, 0.22], [u, 0.66, 0.22]);
    const cloth = roll < 0.5 ? things.gold : things.blue;
    const [a, b, c, d] = [site.p(-0.95, 0.5, 0.2), site.p(0.2, 0.5, 0.2), site.p(0.2, -0.05, 1.2), site.p(-0.95, -0.05, 1.2)];
    const front = site.way > 0 ? -0.95 : 0.2;
    pen.poly(things.coal, [site.p(front, 0.5, 0.2), site.p(front, -0.05, 1.2), site.p(front, -0.6, 0.2)]);
    pen.poly(cloth, [a, b, c, d]);
    for (const t of [0.2, 0.6]) pen.facet(things.white, between(a, b, t), between(a, b, t + 0.18), between(d, c, t + 0.18), between(d, c, t));
    site.stand(0.72, 0.0, 0.2, 0.82, (man) => drawPerson(man, wears[0], POSES.carry, (p) => {
      p.line(things.wood, 0.03, [0.2, -0.5], [1.0, -1.1]);
      p.line(things.white, 0.014, [1.0, -1.1], [1.06, 0.1]);
    }));
    const [x, y] = site.p(-1.2, -0.4, 0.2);
    pen.line(things.wood, 0.05, [x, y], [x, y - 1.7]);
    pen.poly(things.red, [[x, y - 1.7], [x - 0.5, y - 1.5], [x, y - 1.3]]);
  },
  // Tea on the water
  (site, things, wears) => {
    const { pen } = site;
    hull(site, things.plum, things.gold, 1.85, 1.6, 0.4, 0.6, things.wood);
    for (const [u, v] of [[-1.2, -0.56], [1.0, -0.56]]) site.bar(things.white, 0.06, [u, v, 0.4], [u, v, 1.62]);
    [-0.75, 0.55].forEach((u, i) => site.stand(u, -0.24, 0.42, 0.86, (man) => drawPerson(man, wears[i], { ...POSES.sit, feet: [[0.1, 0.1], [0.16, 0.1]] }, (p) => p.box(things.white, 0.2, -0.34, 0.12, 0.1, 0.02)), i === 1));
    const [tx, ty] = site.p(-0.1, 0.12, 0.4);
    pen.line(things.wood, 0.08, [tx, ty], [tx, ty - 0.34]);
    pen.ball(things.white, tx, ty - 0.36, 0.42, 0.17);
    pen.ball(things.blue, tx, ty - 0.52, 0.16, 0.13);
    pen.line(things.blue, 0.045, [tx + 0.14, ty - 0.52], [tx + 0.27, ty - 0.64]);
    pen.disc(things.gold, tx, ty - 0.66, 0.04);
    for (const [u, v] of [[-1.2, 0.56], [1.0, 0.56]]) site.bar(things.white, 0.06, [u, v, 0.4], [u, v, 1.5]);
    // Awning with stripes
    const strips = 8;
    for (let i = 0; i < strips; i++) {
      const [u0, u1] = [mix(-1.36, 1.16, i / strips), mix(-1.36, 1.16, (i + 1) / strips)];
      const color = i % 2 ? things.white : things.red;
      pen.poly(color, [site.p(u0, -0.7, 1.66), site.p(u1, -0.7, 1.66), site.p(u1, 0.7, 1.52), site.p(u0, 0.7, 1.52)], 0.014);
      const [l, r] = [site.p(u0, 0.7, 1.52), site.p(u1, 0.7, 1.52)];
      pen.form(color, (c) => {
        c.moveTo(...l);
        c.lineTo(...r);
        c.quadraticCurveTo(r[0], r[1] + 0.24, (l[0] + r[0]) / 2, (l[1] + r[1]) / 2 + 0.24);
        c.quadraticCurveTo(l[0], l[1] + 0.24, ...l);
      }, 0.014);
    }
    site.pot(things.green, 1.4, 0.1, 0.4, 0.7, things.gold, things.leaf);
  },
  // Somebody travels in a bath
  (site, things, wears) => {
    const { pen } = site;
    const [x, y] = site.p(0, 0, 0);
    pen.disc(withAlpha(pen.look.pale, 0.5), x, y, 1.1, 0.42);
    const tub = (c: Ctx) => {
      c.moveTo(x - 0.98, y - 0.68);
      c.bezierCurveTo(x - 0.86, y + 0.2, x + 0.86, y + 0.2, x + 0.98, y - 0.68);
      c.ellipse(x, y - 0.68, 0.98, 0.3, 0, 0, Math.PI, true);
    };
    site.pen.at(x - 0.3, y - 0.5, 1, (man) => drawPerson(man, wears[0], { hip: [0, 0], neck: [0, -0.32], hands: [[0.34, -0.72], [0.3, -0.2]], feet: [[0.2, 0.1], [0.3, 0.1]], mood: 'sing' }, (p) => p.line(things.wood, 0.05, [0.3, -0.86], [0.42, -0.5])));
    for (const [dx, dy, r] of [[-0.7, -0.72, 0.17], [-0.44, -0.66, 0.2], [0.02, -0.64, 0.22], [0.36, -0.72, 0.24], [0.68, -0.7, 0.18]]) pen.ball(things.foam, x + dx, y + dy, r, r * 0.86, 0, 0.012);
    pen.form(things.blue, tub);
    pen.curve(things.white, 0.09, [[x - 0.98, y - 0.68], [x - 0.6, y - 0.44], [x, y - 0.36], [x + 0.6, y - 0.44], [x + 0.98, y - 0.68]]);
    pen.line(things.gold, 0.07, [x + 0.8, y - 0.7], [x + 0.8, y - 1.0], [x + 0.6, y - 1.0]);
    pen.poly(things.red, [[x - 0.5, y - 0.2], [x - 0.2, y - 0.14], [x - 0.36, y + 0.02]]);
  },
  // The ferry takes one cow
  (site, things, wears) => {
    hull(site, things.gold, things.red, 1.7, 1.5, 0.3, 0.3, things.wood);
    for (const u of [-1.4, -0.7, 0, 0.7, 1.3]) site.bar(things.white, 0.05, [u, -0.66, 0.3], [u, -0.66, 0.72]);
    site.bar(things.white, 0.06, [-1.4, -0.66, 0.72], [1.3, -0.66, 0.72]);
    site.stand(0.35, 0, 0.3, 1.05, (cow) => drawCow(cow, things.white, things.coal, things.red));
    site.stand(-1.0, 0.1, 0.3, 0.95, (man) => drawPerson(man, wears[0], POSES.carry, (p) => p.line(things.wood, 0.045, [0.42, -1.2], [0.2, 0.3])));
  },
];

// ── What stands in the fields. A field is LONG by FIELD. ─────────

const LONG = 5.2;
const STEP = 1.02;
const HALF = 1.42;
const PATH = 1.25;
const FIELD = 3.1;
const WIDE = HALF * 2 + PATH * 2 + FIELD;

function drawTree(pen: Pen, things: Things, fruit: string, size: number) {
  pen.at(0, 0, size, (tree) => {
    tree.disc(withAlpha(pen.look.ink, 0.22), 0.1, 0, 0.6, 0.2);
    tree.limb(things.wood, [[0, 0], [0, -0.9]], [0.11, 0.08]);
    tree.blob(things.leaf, [[-0.72, -1.05], [-0.62, -1.62], [0, -1.95], [0.62, -1.62], [0.72, -1.02], [0, -0.72]]);
    tree.disc(light(pen.look, things.leaf, 0.2), -0.24, -1.5, 0.3, 0.22, -0.4);
    for (const [x, y] of [[-0.42, -1.12], [0.02, -1.3], [0.4, -1.5], [0.42, -1.02], [-0.1, -0.94], [-0.4, -1.5], [0.08, -1.7]]) tree.ball(fruit, x, y, 0.1, 0.1, 0, 0.016);
  });
}

type Plot = (site: Site, things: Things, wears: readonly Outfit[], roll: number) => void;

const rowsOf = (site: Site, count: number, draw: (u: number, v: number, i: number, j: number) => void, along = 10) => {
  for (let j = 0; j < count; j++) for (let i = along - 1; i >= 0; i--) draw(mix(0.4, LONG - 0.4, (i + 0.5) / along), mix(0.5, FIELD - 0.3, (j + 0.5) / count), i, j);
};

const PLOTS: readonly Plot[] = [
  // The lock keeper's house. The kettle is always on.
  (site, things, wears, roll) => {
    const { pen } = site;
    const { look } = pen;
    const [u0, u1, v0, v1] = [2.3, 4.5, 0.7, 2.3];
    site.box(u0, v0, u1, v1, 0, 1.0, things.white);
    const roof = roll < 0.5 ? things.red : things.blue;
    const ridge = 1.86;
    const vm = (v0 + v1) / 2;
    pen.poly(light(look, things.white, 0.4), [site.p(u0, v0, 1), site.p(u0, vm, ridge - 0.08), site.p(u0, v1, 1)]);
    const [n0, n1, t0, t1] = [site.p(u0 - 0.16, v1 + 0.16, 0.92), site.p(u1 + 0.16, v1 + 0.16, 0.92), site.p(u0 - 0.16, vm, ridge), site.p(u1 + 0.16, vm, ridge)];
    pen.poly(deep(look, roof, 0.3), [site.p(u0 - 0.16, v0 - 0.16, 0.92), t0, site.p(u0 - 0.16, vm, ridge - 0.16), site.p(u0 - 0.16, v0 - 0.02, 0.88)]);
    pen.poly(roof, [n0, n1, t1, t0]);
    for (let i = 1; i < 5; i++) pen.line(deep(look, roof, 0.26), 0.022, between(n0, t0, i / 5), between(n1, t1, i / 5));
    site.patch(things.green, v1, 3.2, 3.6, 0, 0.74);
    for (const u of [2.5, 3.86]) {
      site.patch(things.glass, v1, u, u + 0.44, 0.34, 0.74);
      site.bar(things.white, 0.035, [u + 0.22, v1, 0.34], [u + 0.22, v1, 0.74]);
    }
    const [wx, wy] = site.p(u0, vm, 0.66);
    pen.ball(things.glass, wx, wy, 0.17, 0.2);
    const [cx, cy] = site.p(3.9, vm, ridge);
    pen.box(things.stone, cx - 0.13, cy - 0.34, 0.26, 0.46, 0.02);
    smoke(pen, things.foam, cx, cy - 0.34, 1);
    for (const u of [2.2, 4.4]) site.pot(things.red, u, v1 + 0.4, 0, 0.8, things.gold, things.leaf);
    const [x, y] = site.p(1.5, 2.3, 0);
    pen.line(things.wood, 0.07, [x, y], [x, y - 0.4]);
    pen.ball(things.white, x, y - 0.42, 0.44, 0.19);
    for (const dx of [-0.22, 0.24]) pen.box(things.red, x + dx - 0.06, y - 0.54, 0.12, 0.1, 0.02, 0.012);
    site.stand(0.75, 2.2, 0, 1.05, (man) => drawPerson(man, { ...wears[0], cap: 'cap' }, POSES.carry, (p) => drawKettle(p, things, 0.42, -0.5)));
    site.stand(2.3, 2.85, 0, 1, (man) => drawPerson(man, wears[1], POSES.wave), true);
  },
  (site, things, wears, roll) => {
    site.stand(3.5, 0.9, 0, 1.15, (cow) => drawCow(cow, things.white, things.coal, things.red), roll < 0.5);
    site.stand(1.3, 1.5, 0, 1.15, (cow) => drawCow(cow, roll < 0.5 ? things.wood : things.white, roll < 0.5 ? things.white : things.wood, things.red), roll > 0.3);
    site.stand(3.0, 2.7, 0, 1.1, (cow) => drawCow(cow, things.white, things.coal, things.red), roll > 0.6);
    site.stand(4.4, 2.4, 0, 0.95, (man) => drawPerson(man, wears[0], POSES.wave), true);
    for (const [u, v] of [[0.6, 2.8], [2.1, 0.6], [4.7, 1.2]]) site.stand(u, v, 0, 0.5, (pen) => {
      for (const x of [-0.3, 0, 0.3]) pen.ball(things.gold, x, -0.12 - Math.abs(x) * 0.3, 0.12, 0.12, 0, 0.02);
    });
  },
  (site, things, wears, roll) => {
    [[3.9, 0.8], [2.6, 1.0], [1.0, 1.0], [3.4, 1.9], [1.9, 2.1], [0.9, 2.8], [2.9, 2.8]].forEach(([u, v], i) => site.stand(u, v, 0, 0.95, (sheep) => drawSheep(sheep, i === 4 ? things.coal : things.white, i === 4 ? things.white : things.coal, i % 2 === 0), (i + roll * 3) % 2 < 1));
    site.stand(4.5, 2.0, 0, 1, (man) => drawPerson(man, wears[0], POSES.carry, (p) => p.curve(things.wood, 0.045, [[0.3, 0.05], [0.28, -0.9], [0.4, -1.1], [0.52, -0.96]])), true);
  },
  // Cabbages or pumpkins, and a scarecrow that a bird likes
  (site, things, wears, roll) => {
    const { pen } = site;
    const kind = roll < 0.5;
    for (let j = 0; j < 5; j++) site.mat(deep(pen.look, things.wood, 0.1), 0.3, mix(0.5, FIELD - 0.3, (j + 0.5) / 5) - 0.2, LONG - 0.3, mix(0.5, FIELD - 0.3, (j + 0.5) / 5) + 0.2);
    rowsOf(site, 5, (u, v, i, j) => {
      if ((i === 6 && j === 2) || (i < 2 && j === 1)) return;
      const [x, y] = site.p(u, v, 0);
      pen.ball(kind ? things.leaf : things.gold, x, y - 0.1, 0.21, 0.16, 0, 0.018);
      if (kind) pen.disc(light(pen.look, things.leaf, 0.45), x, y - 0.13, 0.1, 0.08);
      else pen.line(things.leaf, 0.04, [x, y - 0.24], [x + 0.05, y - 0.32]);
    });
    site.stand(3.5, 1.9, 0, 1.15, (p) => {
      p.line(things.wood, 0.06, [0, 0], [0, -1.0]);
      p.line(things.wood, 0.055, [-0.5, -0.78], [0.5, -0.78]);
      p.poly(things.blue, [[-0.42, -0.86], [0.42, -0.86], [0.4, -0.66], [0.16, -0.66], [0.2, -0.28], [-0.2, -0.28], [-0.16, -0.66], [-0.4, -0.66]]);
      p.ball(things.gold, 0, -1.0, 0.15);
      p.poly(things.red, [[-0.24, -1.08], [0.24, -1.08], [0.1, -1.34], [-0.1, -1.34]]);
      p.at(0.46, -0.8, 0.5, (bird) => drawBird(bird, things.coal, things.blue, things.gold));
    });
    site.stand(0.8, 1.2, 0, 1.05, (man) => drawPerson(man, { ...wears[0], cap: 'straw' }, POSES.carry, (p) => p.line(things.wood, 0.045, [0.1, -0.7], [0.62, 0])));
  },
  // Tulips in stripes
  (site, things, wears, roll) => {
    const { pen } = site;
    const colors = [things.red, things.gold, things.plum, things.white, things.red, things.blue];
    for (let j = 0; j < 6; j++) {
      const v = mix(0.4, FIELD - 0.2, (j + 0.5) / 6);
      site.mat(things.leaf, 0.3, v - 0.19, LONG - 0.3, v + 0.19);
      for (let i = 15; i >= 0; i--) {
        const [x, y] = site.p(mix(0.4, LONG - 0.4, i / 15), v, 0);
        const bloom = colors[(j + Math.floor(roll * 6)) % 6];
        pen.line(things.leaf, 0.035, [x, y], [x, y - 0.2]);
        pen.poly(bloom, [[x - 0.09, y - 0.38], [x - 0.03, y - 0.3], [x, y - 0.4], [x + 0.03, y - 0.3], [x + 0.09, y - 0.38], [x + 0.07, y - 0.2], [x - 0.07, y - 0.2]], 0.014);
      }
      if (j === 3) site.stand(1.3 + roll * 2, v + 0.2, 0, 1.05, (man) => drawPerson(man, { ...wears[0], cap: 'scarf' }, POSES.carry, (p) => {
        for (const dx of [0, 0.1, 0.2]) p.ball(things.red, 0.22 + dx, -0.68, 0.07, 0.08);
        p.poly(things.gold, [[0.12, -0.6], [0.54, -0.6], [0.46, -0.36], [0.2, -0.36]]);
      }));
    }
  },
  // Hay, and somebody who should be working
  (site, things, wears) => {
    const { pen } = site;
    const { look } = pen;
    const straw = near(look, 46, look.night ? 0.62 : 0.74);
    for (let j = 0; j < 6; j++) site.bar(deep(look, straw, 0.12), 0.05, [0.4, 0.5 + j * 0.52, 0], [LONG - 0.4, 0.5 + j * 0.52, 0]);
    for (const [u, v, s] of [[3.9, 0.9, 1], [1.7, 1.3, 1.1], [3.3, 2.7, 0.9]]) site.stand(u, v, 0, s, (p) => {
      p.disc(withAlpha(look.ink, 0.22), 0.1, 0, 0.9, 0.24);
      p.form(straw, (c) => {
        c.moveTo(-0.76, -0.1);
        c.bezierCurveTo(-0.8, -0.8, -0.3, -1.1, 0, -1.4);
        c.bezierCurveTo(0.3, -1.1, 0.8, -0.8, 0.76, -0.1);
        c.quadraticCurveTo(0, 0.2, -0.76, -0.1);
      });
      for (const [x, y] of [[-0.4, -0.3], [-0.1, -0.6], [0.3, -0.36], [0.05, -0.16], [0.18, -0.9], [-0.28, -0.8], [0.5, -0.14]]) p.line(deep(look, straw, 0.3), 0.03, [x, y], [x - 0.08, y + 0.2]);
    });
    site.stand(1.2, 2.5, 0, 1.05, (man) => drawPerson(man, { ...wears[0], cap: 'straw' }, { hip: [0, -0.1], neck: [-0.3, -0.24], hands: [[-0.42, -0.3], [-0.06, -0.24]], feet: [[0.46, 0], [0.4, -0.12]], nod: -0.9, mood: 'sleep' }));
    site.bar(things.wood, 0.05, [2.4, 2.3, 0], [2.2, 2.1, 1.1]);
  },
  // An orchard with a ladder
  (site, things, wears, roll) => {
    const fruit = roll < 0.5 ? things.red : things.gold;
    for (const [u, v, s] of [[4.2, 0.9, 1], [2.4, 0.9, 0.95], [0.8, 1.1, 1.02], [3.6, 2.6, 0.94], [1.6, 2.7, 1.02]]) site.stand(u, v, 0, s, (pen) => drawTree(pen, things, fruit, 1));
    site.stand(2.6, 2.5, 0, 1, (man) => {
      drawPerson(man, wears[0], POSES.wave, (p) => p.ball(fruit, 0.28, -1.12, 0.09));
      man.poly(things.gold, [[-0.62, -0.26], [-0.2, -0.26], [-0.28, 0], [-0.54, 0]]);
      for (const x of [-0.54, -0.41, -0.28]) man.ball(fruit, x, -0.29, 0.08);
    }, true);
  },
  // Kites and a picnic
  (site, things, wears, roll) => {
    const { pen } = site;
    for (let i = 0; i < 6; i++) for (let j = 0; j < 4; j++) site.mat((i + j) % 2 ? things.red : things.white, 2.2 + i * 0.32, 1.1 + j * 0.34, 2.52 + i * 0.32, 1.44 + j * 0.34);
    site.stand(3.2, 1.7, 0, 1, (p) => {
      p.poly(things.gold, [[-0.2, -0.2], [0.24, -0.2], [0.18, 0], [-0.14, 0]]);
      p.ball(things.red, 0.36, -0.06, 0.1);
      p.poly(things.white, [[-0.5, -0.04], [-0.3, -0.1], [-0.26, 0]]);
    });
    site.stand(2.1, 1.0, 0, 0.95, (man) => drawPerson(man, wears[0], { ...POSES.sit, feet: [[0.4, 0], [0.34, 0.02]] }));
    site.stand(4.3, 2.2, 0, 0.95, (man) => drawPerson(man, wears[1], { ...POSES.sit, feet: [[0.4, 0], [0.34, 0.02]] }), true);
    site.stand(1.0, 2.4, 0, 0.8, (man) => drawPerson(man, wears[2], { ...POSES.walk, hands: [[0.1, -0.5], [0.24, -1.0]] }));
    const [x, y] = site.p(1.0, 2.4, 0);
    const [kx, ky] = [x + 0.9 + roll * 0.6, y - 2.0];
    pen.curve(things.white, 0.02, [[x + 0.2, y - 0.8], [x + 0.7, y - 1.2], [kx, ky + 0.3]]);
    pen.poly(things.plum, [[kx, ky - 0.4], [kx + 0.3, ky], [kx, ky + 0.4], [kx - 0.3, ky]]);
    pen.facet(things.gold, [kx, ky - 0.4], [kx + 0.3, ky], [kx, ky]);
    pen.facet(things.gold, [kx, ky + 0.4], [kx - 0.3, ky], [kx, ky]);
  },
];

function drawKettle(pen: Pen, things: Things, x: number, y: number) {
  pen.arc(things.coal, 0.035, x, y - 0.1, 0.13, Math.PI, TAU);
  pen.limb(things.blue, [[x + 0.1, y], [x + 0.24, y - 0.12]], [0.05, 0.03]);
  pen.blob(things.blue, [[x - 0.12, y - 0.1], [x + 0.12, y - 0.1], [x + 0.17, y + 0.1], [x - 0.17, y + 0.1]]);
  pen.disc(things.gold, x, y - 0.14, 0.03);
  for (const dx of [0.28, 0.36]) pen.curve(things.foam, 0.022, [[x + dx, y - 0.18], [x + dx + 0.05, y - 0.28], [x + dx, y - 0.38]]);
}

const hedge = (site: Site, things: Things, from: Dot, to: Dot, size = 1) => {
  const { pen } = site;
  const count = Math.max(2, Math.round(Math.hypot(to[0] - from[0], to[1] - from[1]) / 0.34));
  const spots = Array.from({ length: count + 1 }, (_, i) => between(from, to, i / count)).sort((a, b) => a[1] - a[0] - b[1] + b[0]);
  const bush = (c: Ctx) => {
    for (const [i, [u, v]] of spots.entries()) {
      const [x, y] = site.p(u, v, 0.2 * size);
      const r = (0.27 + 0.05 * Math.sin(i * 2.4)) * size;
      c.moveTo(x + r, y);
      c.ellipse(x, y, r, r * 0.94, 0, 0, TAU);
    }
  };
  pen.form(things.leaf, bush);
  pen.form(light(pen.look, things.leaf, 0.16), (c) => {
    for (const [u, v] of spots) {
      const [x, y] = site.p(u, v, 0.3 * size);
      c.moveTo(x + 0.13, y);
      c.ellipse(x - 0.03, y, 0.13 * size, 0.09 * size, 0, 0, TAU);
    }
  }, 0);
};

// ── Locks ─────────

/** What a chamber does right now. `fill` 1 means as high as the chamber above when that one is empty. */
interface Chamber {
  fill: number;
  /** The gate at its upper end stands open, so both sides have the same level */
  open: boolean;
  /** Water shoots in through the upper gate */
  filling: boolean;
}

const levelOf = (k: number, fill: number) => k * STEP - 0.24 - (1 - fill) * STEP;

function drawChamber(site: Site, things: Things, k: number, fill: number, detail: boolean) {
  const { pen } = site;
  const { look } = pen;
  const [u0, u1, z, level] = [k * LONG, (k + 1) * LONG, k * STEP, levelOf(k, fill)];
  // The far wall, wet up to the high mark
  const wall = deep(look, things.stone, 0.26);
  site.patch(wall, -HALF, u0, u1, level, z, 0.016);
  const wet = Math.min(z - 0.24, z);
  if (level < wet - 0.05) site.patch(deep(look, lerpColor(things.stone, things.green, 0.5), 0.34), -HALF, u0, u1, level, wet, 0);
  if (detail) {
    for (let row = 1; row * 0.26 < z - level; row++) {
      site.bar(deep(look, wall, 0.35), 0.018, [u0, -HALF, z - row * 0.26], [u1, -HALF, z - row * 0.26]);
      for (let i = 0; i < 9; i++) site.bar(deep(look, wall, 0.35), 0.016, [u0 + (i + (row % 2) * 0.5) * 0.58, -HALF, z - row * 0.26], [u0 + (i + (row % 2) * 0.5) * 0.58, -HALF, Math.max(level, z - (row + 1) * 0.26)]);
    }
  }
  for (const du of [0, 0.22]) site.bar(things.coal, 0.045, [u0 + 1.0 + du, -HALF, z], [u0 + 1.0 + du, -HALF, level]);
  for (let step = 0.12; step < z - level; step += 0.2) site.bar(things.coal, 0.035, [u0 + 1.0, -HALF, z - step], [u0 + 1.22, -HALF, z - step]);
  // Water, cut off by the near wall. It can also be seen through an open lower gate.
  pen.clip((c) => [[u0, -HALF, z], [u1, -HALF, z], [u1, HALF, z], [u0, HALF, z], [u0, HALF, z - STEP], [u0, -HALF, z - STEP]].forEach(([u, v, h]) => c.lineTo(...slant(u, v, h))), () => {
    site.mat(things.water, u0 - 0.1, -HALF, u1 + 0.6, HALF + 0.6, level);
    site.mat(deep(look, things.water, 0.18), u0 - 0.1, -HALF, u1 + 0.6, -HALF + 0.34, level);
    for (const [u, v, l] of [[0.7, 0.2, 0.9], [2.4, -0.5, 1.2], [3.5, 0.7, 0.9], [1.6, 0.95, 0.8], [4.2, -0.1, 0.6], [0.3, -0.7, 0.7]]) site.bar(things.foam, 0.03, [u0 + u, v, level], [u0 + u + l, v, level]);
  });
}

function drawGates(site: Site, things: Things, k: number, below: number, chamber: Chamber, detail: boolean, color: string) {
  const { pen } = site;
  const { look } = pen;
  const u = (k + 1) * LONG;
  const top = (k + 1) * STEP + 0.12;
  const beam = (hinge: Dot, end: Dot) => {
    const [a, b] = [site.p(hinge[0], hinge[1], top + 0.32), site.p(end[0], end[1], top + 0.32)];
    pen.line(things.coal, 0.1, site.p(hinge[0], hinge[1], top), a);
    pen.limb(color, [a, b], [0.1, 0.13]);
    pen.limb(things.white, [between(a, b, 0.8), b], [0.125, 0.13]);
  };
  const leaf = (from: Dot, to: Dot) => {
    const at = (t: number, z: number) => site.p(...between(from, to, t), z);
    pen.poly(color, [at(0, top), at(1, top), at(1, below), at(0, below)]);
    for (const t of [0.25, 0.5, 0.75]) pen.line(deep(look, color, 0.4), 0.024, at(t, top), at(t, below));
    for (const z of [top - 0.1, top - 0.62]) if (z > below) pen.line(light(look, color, 0.4), 0.08, at(0.03, z), at(0.97, z));
    pen.line(things.white, 0.07, at(0, top), at(1, top));
    if (detail && top - below > 0.5) pen.poly(things.coal, [at(0.36, below + 0.34), at(0.64, below + 0.34), at(0.64, below + 0.12), at(0.36, below + 0.12)], 0);
    return at;
  };
  if (chamber.open) {
    leaf([u + 0.05, -HALF + 0.04], [u + 1.42, -HALF + 0.04]);
    beam([u + 0.05, -HALF], [u - 1.35, -HALF - 0.5]);
    return;
  }
  const far = leaf([u, -HALF], [u + 0.46, 0]);
  const close = leaf([u, HALF], [u + 0.46, 0]);
  beam([u, -HALF], [u - 0.3, -HALF - 1.5]);
  beam([u, HALF], [u - 0.3, HALF + 1.5]);
  const jets = chamber.filling ? 1 : 0.42;
  for (const at of [far, close]) {
    const [x, y] = at(0.5, below + 0.26);
    const reach = -0.7 * jets;
    if (chamber.filling) for (const dx of [-0.12, 0.04, 0.16]) pen.curve(things.foam, 0.1, [[x + dx, y], [x + dx + reach * 0.6, y + 0.02], [x + dx + reach, y + 0.42]]);
    else pen.curve(things.foam, 0.04, [[x + 0.1, y - 0.3], [x + 0.06, y], [x + 0.06, y + 0.24]]);
    for (const [dx, dy, r] of [[-0.9, 0.42, 0.2], [-0.56, 0.5, 0.24], [-0.2, 0.42, 0.18], [-1.15, 0.52, 0.14], [-0.4, 0.34, 0.14]]) pen.ball(things.foam, x + dx * jets, y + dy, r * mix(0.4, 1, chamber.filling ? 1 : 0.2), r * 0.6 * mix(0.4, 1, chamber.filling ? 1 : 0.2), 0, 0.012);
  }
}

function drawBridge(site: Site, things: Things, u: number, z: number, wear: Outfit, bike: boolean) {
  const { pen } = site;
  const { look } = pen;
  const [w, reach, high] = [0.95, HALF + 0.95, 0.95];
  const brick = lerpColor(things.stone, things.red, look.single ? 0.2 : 0.55);
  const arc = (t: number) => z + 0.08 + Math.sin(t * Math.PI) * high;
  const steps = 14;
  const line = (at: number, more: number) => Array.from({ length: steps + 1 }, (_, i) => site.p(at, mix(-reach, reach, i / steps), arc(i / steps) + more));
  pen.poly(deep(look, brick, 0.2), [...line(u + w, 0.34), ...line(u + w, 0).reverse()]);
  pen.poly(things.path, [...line(u + w, 0), ...line(u, 0).reverse()]);
  const [x, y] = site.p(u + w * 0.5, -0.1, arc(0.48));
  pen.at(x, y, 0.95, (man) => {
    if (bike) {
      for (const dx of [-0.36, 0.36]) {
        man.stroke(things.coal, 0.05, (c) => c.arc(dx, -0.2, 0.2, 0, TAU));
        man.disc(things.white, dx, -0.2, 0.03);
      }
      man.line(things.red, 0.05, [-0.36, -0.2], [-0.12, -0.5], [0.26, -0.5], [0, -0.2], [-0.36, -0.2]);
      man.line(things.red, 0.05, [0.36, -0.2], [0.24, -0.62]);
    }
    drawPerson(man, wear, bike ? { hip: [-0.12, -0.6], neck: [0.02, -0.92], hands: [[0.28, -0.66], [0.24, -0.64]], feet: [[-0.02, -0.1], [0.06, -0.28]] } : POSES.wave);
  });
  // The near side: brick over the arch
  const under = Array.from({ length: steps + 1 }, (_, i) => {
    const t = i / steps;
    return site.p(u, mix(-HALF - 0.06, HALF + 0.06, t), z - 0.02 + Math.sin(t * Math.PI) * 0.72);
  });
  pen.poly(brick, [...line(u, 0.34), site.p(u, reach, z), ...under.reverse(), site.p(u, -reach, z)]);
  pen.curve(things.white, 0.09, line(u, 0.34));
  for (const point of under.filter((_, i) => i % 2 === 0)) pen.ball(things.white, point[0], point[1] - 0.05, 0.075, 0.075, 0, 0.012);
}

// scheme-mode: semantic — bg tints the hill, foregrounds for water, gates, boats and people
export const canalLockStaircase: PatternGenerator = {
  name: 'canal-lock-staircase',
  displayName: 'Canal Lock Staircase',
  description:
    'Boats climb a hill through staircases of canal locks, seen from a slant: gates with balance beams, foaming sluices, houseboats with flower pots, a very long narrow boat, a tug, a swan, ducks, bridges, hedges, tulip fields and keepers with a kettle.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const lockSize = getParam(options, paramDefs, 'lockSize');
    const waterLevel = getParam(options, paramDefs, 'waterLevel');
    const boats = getParam(options, paramDefs, 'boats');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.093 * lockSize, 17);
    const [slideU, slideV, flip, firstBoat, firstPlot, strideRoll] = rolls(forkRand(rand), 6);
    const stride = pick([3, 4, 7, 8], strideRoll);
    const cellAt = forkPlaces(rand);
    const day = (hue: number, level: number, after: number) => near(look, hue, night ? after : level);
    const things: Things = {
      water: day(205, single ? 0.55 : 0.52, 0.4),
      foam: toned(look, pale, night ? 0.88 : 0.97),
      stone: toned(look, lerpColor(day(35, 0.7, 0.5), pale, 0.4), night ? 0.5 : 0.78),
      path: lerpColor(bg, day(42, 0.84, 0.34), single ? 0.3 : 0.6),
      grass: lerpColor(day(105, single ? 0.84 : 0.68, 0.26), bg, night ? 0.3 : 0.14),
      leaf: day(135, single ? 0.5 : 0.48, 0.42),
      wood: day(28, single ? 0.36 : 0.44, 0.44),
      white: toned(look, pale, night ? 0.9 : 0.98),
      red: day(6, single ? 0.44 : 0.48, 0.54),
      blue: day(215, single ? 0.3 : 0.42, 0.52),
      gold: day(45, single ? 0.76 : 0.74, 0.76),
      green: day(150, single ? 0.4 : 0.44, 0.48),
      plum: day(300, single ? 0.5 : 0.46, 0.5),
      coal: toned(look, ink, night ? 0.1 : 0.1),
      glass: night ? near(look, 45, 0.86) : toned(look, near(look, 205, 0.6), single ? 0.24 : 0.32),
    };
    const clothes = single ? [things.white, things.red, things.gold] : [things.red, things.gold, things.blue, things.white, things.plum, things.green];

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit * (flip < 0.5 ? 1 : -1), unit);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    // The hill moves by less than one lock
    const [offU, offV] = [slideU * LONG, slideV * WIDE];
    const [offX, offY] = slant(offU, offV, (offU / LONG) * STEP);
    ctx.translate(offX, offY);
    const pen = new Pen(ctx, look, unit, 0.024);
    const site = new Site(pen);
    const fine = unit > 26;
    const slope = STEP / LONG;
    const [left, right, above, below] = [-halfX - offX, halfX - offX, -halfY - offY, halfY - offY];
    // Which strips across the hill reach the picture
    const across = (x: number, y: number) => (y + (x * (DOWN + slope)) / ACROSS) / (2 * DOWN + slope);
    const [firstRow, lastRow] = [Math.floor((across(left, above) - 5) / WIDE), Math.ceil((across(right, below) + 6) / WIDE)];
    const seen = (u: number, v: number, z: number, grow: number) => {
      const [x, y] = slant(u, v, z);
      return x > left - grow && x < right + grow && y > above - grow && y < below + grow;
    };
    const stateOf = (row: number, k: number): Chamber & { long: boolean } => {
      const [pairRoll, longRoll] = rolls(cellAt(row, Math.floor(k / 2), 1), 2);
      const [fillRoll, flowRoll] = rolls(cellAt(row, k, 2), 2);
      const paired = pairRoll < 0.56;
      const first = wrap(k, 2) === 0;
      if (paired) return { fill: first ? 1 : 0, open: first, filling: !first && flowRoll < 0.4, long: longRoll < 0.5 };
      return { fill: clamp(mix(fillRoll, waterLevel, 0.6) * 1.25 - 0.12, 0.06, 0.94), open: false, filling: flowRoll < 0.6, long: false };
    };

    for (let row = firstRow; row <= lastRow; row++) {
      const middle = row * WIDE;
      const from = Math.floor((left / ACROSS - middle - 6) / LONG);
      const to = Math.ceil((right / ACROSS - middle + 6) / LONG);
      // The field above the canal
      for (let k = to; k >= from; k--) {
        const [u0, z] = [k * LONG, k * STEP];
        const v0 = middle - HALF - PATH - FIELD;
        if (!seen(u0 + LONG / 2, v0 + FIELD / 2, z, 6)) continue;
        const [plotRoll, seedRoll, shadeRoll] = rolls(cellAt(row, k, 3), 3);
        const wears = [0, 1, 2].map((i) => outfitOf(look, forkRand(cellAt(row, k, 4 + i)), things.grass, ['none', 'cap', 'straw', 'brim', 'scarf'], clothes));
        const index = wrap(k * 3 + row * 2 + Math.floor(firstPlot * PLOTS.length), PLOTS.length);
        const field = lerpColor(things.grass, index === 5 ? near(look, 46, night ? 0.4 : 0.82) : plotRoll < 0.5 ? things.leaf : things.path, index === 5 ? 0.6 : 0.1 + shadeRoll * 0.14);
        pen.at(...slant(u0, v0, z), 1, (plot) => {
          const land = new Site(plot);
          land.mat(field, 0, 0, LONG + 0.02, FIELD);
          // The bank down to the next terrace
          plot.poly(deep(look, field, 0.3), [land.p(0, 0, 0), land.p(0, FIELD, 0), land.p(0, FIELD, -STEP), land.p(0, 0, -STEP)], 0);
          for (let i = 0; i < 7; i++) land.bar(deep(look, field, 0.46), 0.035, [0, 0.3 + i * 0.5, -0.24 - (i % 3) * 0.2], [0, 0.36 + i * 0.5, -0.46 - (i % 3) * 0.2]);
          hedge(land, things, [0.1, 0.1], [LONG - 0.7, 0.1], 0.8);
          PLOTS[index](land, things, wears, seedRoll);
          hedge(land, things, [0.05, 0.2], [0.05, FIELD - 0.2], 0.72);
        });
      }
      // The canal and its two tow paths
      for (let k = to; k >= from; k--) {
        const [u0, z] = [k * LONG, k * STEP];
        const state = stateOf(row, k);
        const lower = stateOf(row, k - 1);
        if (!seen(u0 + LONG / 2, middle, z, 7)) continue;
        const place = cellAt(row, k, 7);
        const [boatRoll, boatKind, wayRoll, bridgeRoll, farRoll, nearRoll, duckRoll, bankRoll, gateRoll, bikeRoll] = rolls(place, 10);
        const wears = [0, 1, 2, 3, 4, 5].map(() => outfitOf(look, forkRand(place), things.path, ['none', 'cap', 'straw', 'brim', 'beret', 'bobble', 'none'], clothes));
        pen.at(...slant(0, middle, 0), 1, (strip) => {
          const land = new Site(strip);
          for (const side of [-1, 1]) {
            const [a, b] = side < 0 ? [-HALF - PATH, -HALF] : [HALF, HALF + PATH];
            land.mat(things.path, u0, a, u0 + LONG + 0.02, b, z);
            strip.poly(things.stone, [land.p(u0, a, z), land.p(u0, b, z), land.p(u0, b, z - STEP), land.p(u0, a, z - STEP)], 0.016);
            for (let i = 1; i < 4; i++) land.bar(deep(look, things.stone, 0.25), 0.02, [u0, a, z - i * 0.25], [u0, b, z - i * 0.25]);
            land.mat(things.grass, u0, side < 0 ? a : b - 0.22, u0 + LONG, side < 0 ? a + 0.22 : b, z);
            // Steps up to the next lock
            const [s0, s1] = side < 0 ? [a + 0.3, a + 0.86] : [b - 0.86, b - 0.3];
            for (let i = 3; i >= 0; i--) land.box(u0 + LONG - 1.0 + i * 0.25, s0, u0 + LONG - 0.75 + i * 0.25, s1, z, z + ((i + 1) / 4) * STEP, things.stone, light(look, things.stone, 0.4), 0.014);
          }
          drawChamber(land, things, k, state.fill, fine);
          // Edge stones
          for (const [a, b] of [[-HALF - 0.24, -HALF], [HALF, HALF + 0.24]]) {
            land.mat(light(look, things.stone, 0.45), u0, a, u0 + LONG, b, z, 0.016);
            for (let i = 1; i < 8; i++) land.bar(deep(look, things.stone, 0.3), 0.018, [u0 + (i / 8) * LONG, a, z], [u0 + (i / 8) * LONG, b, z]);
          }
          drawGates(land, things, k, levelOf(k, state.fill), state, fine, gateRoll < 0.5 ? things.coal : gateRoll < 0.75 ? things.green : things.red);

          // On the far path
          const far = Math.floor(farRoll * 7);
          const v = -HALF - 0.62;
          if (farRoll * 7 - far < 0.2 + boats * 0.8) {
            if (far === 0) { // The horse that has done this for years
              land.stand(u0 + 2.6, v, z, 1, (p) => drawHorse(p, things));
              land.stand(u0 + 1.3, v, z, 1, (p) => drawPerson(p, wears[1], POSES.walk));
            } else if (far === 1) {
              land.stand(u0 + 2.9, v, z, 1, (p) => drawPerson(p, wears[1], POSES.walk));
              land.stand(u0 + 2.0, v + 0.1, z, 0.75, (p) => drawPerson(p, wears[2], POSES.wave));
              land.stand(u0 + 3.6, v, z, 0.7, (p) => drawDog(p, things.white, things.wood, things.red));
            } else if (far === 2) land.stand(u0 + 2.4, v, z, 1, (p) => drawPerson(p, { ...wears[1], cap: 'cap' }, POSES.carry, (h) => drawKettle(h, things, 0.42, -0.5)));
            else if (far === 3) {
              land.stand(u0 + 3.0, v, z, 1, (p) => drawPerson(p, wears[1], POSES.wave));
              land.stand(u0 + 2.0, v, z, 0.95, (p) => drawPerson(p, wears[2], POSES.wave), true);
            } else if (far === 4) land.stand(u0 + 2.6, v, z, 1, (p) => drawLamp(p, things));
            else if (far === 5) for (let i = 0; i < 3; i++) land.stand(u0 + 1.8 + i * 0.75, v, z, 0.62, (p) => drawPerson(p, wears[1 + i], i ? POSES.walk : POSES.wave));
            else land.stand(u0 + 2.2, v, z, 1, (p) => { // Fresh bread by bicycle
              for (const x of [-0.42, 0.42]) p.stroke(things.coal, 0.05, (c) => c.arc(x, -0.24, 0.23, 0, TAU));
              p.line(things.blue, 0.05, [-0.42, -0.24], [-0.16, -0.58], [0.3, -0.58], [0, -0.24], [-0.42, -0.24]);
              p.line(things.blue, 0.05, [0.42, -0.24], [0.28, -0.7]);
              p.poly(things.gold, [[0.36, -0.76], [0.76, -0.76], [0.7, -0.5], [0.42, -0.5]]);
              for (const x of [0.42, 0.54, 0.66]) p.limb(things.wood, [[x, -0.72], [x + 0.06, -1.0]], [0.045, 0.045]);
              drawPerson(p, wears[1], { hip: [-0.16, -0.68], neck: [0, -1.0], hands: [[0.3, -0.72], [0.26, -0.72]], feet: [[-0.02, -0.12], [0.06, -0.32]] });
            });
          }

          // Boats
          const level = levelOf(k, state.fill);
          const edge = (from: number, count: number) => (c: Ctx) => {
            const points: Dot[] = [land.p(from * LONG - 0.3, -HALF, (from - 1) * STEP), land.p(from * LONG, HALF, (from - 1) * STEP)];
            for (let i = 0; i < count; i++) points.push(land.p((from + i) * LONG - 0.02, HALF, (from + i) * STEP), land.p((from + i + 1) * LONG + 0.02, HALF, (from + i) * STEP));
            c.lineTo(points[0][0], points[0][1] - 14);
            for (const point of points) c.lineTo(...point);
            c.lineTo(points[points.length - 1][0], points[points.length - 1][1] - 14);
            c.closePath();
          };
          const crew = wears.slice(3);
          const way = wayRoll < 0.6 ? 1 : -1;
          const longHere = state.long && state.open;
          const longBelow = lower.long && lower.open;
          const present = boatRoll < 0.12 + boats * 0.86;
          if (longHere) strip.clip(edge(k, 2), () => strip.at(...land.p(u0 + LONG * 0.96, 0, level), 1, (p) => narrowBoat(new Site(p, way), things, crew, boatKind, 3.9)));
          else if (!longBelow && present) strip.clip(edge(k, 1), () => {
            const index = wrap(k * stride + row * 5 + Math.floor(firstBoat * BOATS.length), BOATS.length);
            const [bu, bv] = [u0 + (bridgeRoll < 0.3 ? 3.0 : 2.62), -0.1 + (boatKind - 0.5) * 0.3];
            strip.at(...land.p(bu, bv, level), 1, (p) => BOATS[index](new Site(p, way), things, crew, boatKind));
          });
          // Ducks take the lock as well
          if (!longHere && !longBelow && (duckRoll < 0.4 || !present)) strip.clip(edge(k, 1), () => {
            for (let i = 0; i < 4; i++) strip.at(...land.p(u0 + (present ? 0.5 : 3.4) - i * (present ? 0 : 0.62), present ? -0.9 + i * 0.5 : 0.1 + (i % 2) * 0.1, level), i ? 0.42 : 0.66, (p) => drawDuck(p, i ? things.gold : things.white, i ? things.gold : things.green, things.red));
          });
          if (state.open) land.bar(things.white, 0.07, [u0 + LONG + 0.05, HALF - 0.04, z + STEP + 0.12], [u0 + LONG + 1.4, HALF - 0.04, z + STEP + 0.12]);

          if (bridgeRoll < 0.3 && !longBelow && !lower.open) drawBridge(land, things, u0 + 0.62, z, wears[0], bikeRoll < 0.5);

          // On the near path
          const near = Math.floor(nearRoll * 6);
          const nv = HALF + 0.6;
          if (!longBelow && nearRoll * 6 - near < 0.2 + boats * 0.8) {
            if (near === 0) land.stand(u0 + 2.5, nv, z, 1, (p) => drawPerson(p, wears[1], { ...POSES.sit, hip: [0, -0.1], feet: [[0.3, 0.02], [0.24, 0.04]] }, (h) => { // Fishing for boots
              h.line(things.wood, 0.03, [0.2, -0.24], [0.7, -1.0]);
              h.line(things.white, 0.014, [0.7, -1.0], [0.72, -0.62]);
              h.poly(things.coal, [[0.64, -0.62], [0.76, -0.62], [0.76, -0.44], [0.9, -0.4], [0.9, -0.32], [0.64, -0.32]]);
            }));
            else if (near === 1) land.stand(u0 + 2.8, nv, z, 0.62, (p) => drawCat(p, things.gold, things.wood, bankRoll < 0.5 ? 'sit' : 'walk'));
            else if (near === 2) land.stand(u0 + 2.2, nv, z, 1, (p) => drawPerson(p, wears[1], POSES.walk), true);
            else if (near === 3) for (const [du, bloom] of [[1.4, things.red], [1.9, things.gold], [2.4, things.white]] as const) land.pot(things.wood, u0 + du, nv, z, 0.8, bloom, things.leaf);
            else if (near === 4) land.stand(u0 + 2.4, nv, z, 0.8, (p) => drawLamp(p, things));
            else {
              for (const dy of [0, 0.22]) land.box(u0 + 1.9, nv - 0.24, u0 + 2.5, nv + 0.24, z + dy, z + dy + 0.22, things.wood, undefined, 0.014);
              land.stand(u0 + 1.4, nv, z, 1, (p) => drawPerson(p, wears[1], POSES.wave));
            }
          }
          // Somebody has to push, somebody has to sit
          if (state.open) land.stand(u0 + LONG - 1.6, -HALF - 0.34, z, 1, (p) => drawPerson(p, { ...wears[2], cap: 'cap' }, POSES.push));
          else if (gateRoll * 9 % 1 < 0.35 + boats * 0.4) strip.at(...land.p(u0 + LONG - 0.22, HALF + 1.05, z + STEP + 0.54), 1, (p) => drawPerson(p, { ...wears[2], cap: 'cap' }, POSES.sit, (h) => {
            if (bankRoll < 0.5) drawKettle(h, things, 0.4, -0.24);
            else h.box(things.white, 0.22, -0.36, 0.12, 0.11, 0.02);
          }));
        });
      }
    }
    ctx.restore();
  },
};

function drawHorse(pen: Pen, things: Things) {
  const coat = things.wood;
  const dark = things.coal;
  pen.limb(dark, [[-0.62, -0.92], [-0.86, -0.7], [-0.82, -0.36]], [0.06, 0.07, 0.03]);
  for (const [x, foot] of [[-0.46, -0.56], [0.3, 0.42], [-0.36, -0.3], [0.4, 0.3]]) {
    pen.limb(coat, [[x, -0.6], [foot, -0.08]], [0.11, 0.06]);
    pen.box(things.white, foot - 0.09, -0.12, 0.18, 0.12, 0.03);
  }
  pen.blob(coat, [[-0.66, -0.86], [-0.3, -1.0], [0.2, -0.96], [0.52, -0.9], [0.46, -0.52], [0, -0.44], [-0.5, -0.5]]);
  pen.limb(coat, [[0.36, -0.78], [0.62, -1.16], [0.74, -1.3]], [0.22, 0.14, 0.12]);
  pen.limb(coat, [[0.7, -1.32], [0.98, -1.1]], [0.13, 0.085]);
  pen.limb(dark, [[0.4, -1.04], [0.54, -1.3], [0.68, -1.44]], [0.07, 0.07, 0.04]);
  pen.facet(coat, [0.62, -1.4], [0.68, -1.58], [0.76, -1.4]);
  pen.disc(dark, 0.8, -1.28, 0.03);
  pen.limb(things.red, [[0.3, -1.06], [0.42, -0.8], [0.34, -0.54]], [0.06, 0.08, 0.05]);
  pen.curve(things.white, 0.03, [[0.36, -0.7], [-0.2, -0.66], [-0.7, -0.62]]);
}

function drawLamp(pen: Pen, things: Things) {
  pen.disc(withAlpha(near(pen.look, 45, 0.8), 0.28), 0, -1.86, 0.5);
  pen.line(things.coal, 0.07, [0, 0], [0, -1.7]);
  pen.box(things.coal, -0.12, -0.12, 0.24, 0.12, 0.02);
  pen.poly(near(pen.look, 45, 0.86), [[-0.11, -1.68], [0.11, -1.68], [0.17, -2.0], [-0.17, -2.0]]);
  pen.poly(things.coal, [[-0.22, -2.0], [0.22, -2.0], [0, -2.18]]);
}
