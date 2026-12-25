import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'brickSize', label: 'Brick Size', min: 0.75, max: 1.5, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'bonds', label: 'Bonds (all the same to all different)', min: 0, max: 1, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'crew', label: 'Crew', min: 0.3, max: 1, step: 0.05, defaultValue: 0.85 },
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
  sand: string;
  earth: string;
  wood: string;
  white: string;
  red: string;
  blue: string;
  gold: string;
  green: string;
  plum: string;
  coal: string;
  steel: string;
  water: string;
}

// ── Seen from a slant: u runs to the upper right, v to the lower right, z is up ─────────

const ACROSS = 0.86;
const DOWN = 0.45;
const slant = (u: number, v: number, z = 0): Dot => [(u + v) * ACROSS, (v - u) * DOWN - z];

class Site {
  constructor(readonly pen: Pen) {}
  /** A block over a convex outline. Only the sides that can be seen are drawn. */
  block(foot: readonly Dot[], z0: number, z1: number, color: string, top = light(this.pen.look, color, 0.24), rim?: number) {
    const { pen } = this;
    const { look } = pen;
    const area = foot.reduce((sum, [u, v], i) => {
      const [u2, v2] = foot[(i + 1) % foot.length];
      return sum + u * v2 - u2 * v;
    }, 0);
    foot.forEach(([u, v], i) => {
      const [u2, v2] = foot[(i + 1) % foot.length];
      const [nu, nv] = [(v2 - v) * Math.sign(area), (u - u2) * Math.sign(area)];
      if (nv - nu <= 0.0001) return;
      const shade = (nv / Math.hypot(nu, nv) + 1) / 2;
      pen.poly(shade > 0.6 ? deep(look, color, (shade - 0.5) * 0.6) : color, [slant(u, v, z1), slant(u2, v2, z1), slant(u2, v2, z0), slant(u, v, z0)], rim);
    });
    pen.poly(top, foot.map(([u, v]) => slant(u, v, z1)), rim);
  }
  box(u0: number, v0: number, u1: number, v1: number, z0: number, z1: number, color: string, top?: string, rim?: number) {
    this.block([[u0, v0], [u1, v0], [u1, v1], [u0, v1]], z0, z1, color, top, rim);
  }
  mat(color: Paint, u0: number, v0: number, u1: number, v1: number, z = 0, rim = 0) {
    this.pen.poly(color, [slant(u0, v0, z), slant(u1, v0, z), slant(u1, v1, z), slant(u0, v1, z)], rim);
  }
  bar(color: string, width: number, ...points: (readonly [number, number, number])[]) {
    this.pen.line(color, width, ...points.map(([u, v, z]) => slant(u, v, z)));
  }
  stand(u: number, v: number, z: number, size: number, draw: (pen: Pen) => void, mirror = false) {
    this.pen.at(...slant(u, v, z), size, draw, 0, mirror);
  }
}

// ── Bonds. They fill a wall of any length, measured from its corner, with bricks. ─────────

/** Puts one brick down: its tone, then its corners along the wall and up */
type Lay = (tone: number, ...corners: Dot[]) => void;
interface Brick {
  long: number;
  high: number;
  gap: number;
}
type Bond = (lay: Lay, wide: number, top: number, brick: Brick, odd: number) => void;

const tones = (i: number, j: number) => wrap(i * 7 + j * 5 + ((i * j) % 4) * 3, 4);
const put = (lay: Lay, tone: number, s: number, z: number, w: number, h: number, gap: number) => lay(tone, [s + gap, z + gap], [s + w - gap, z + gap], [s + w - gap, z + h - gap], [s + gap, z + h - gap]);

const running: Bond = (lay, wide, top, { long, high, gap }, odd) => {
  for (let j = 0; j * high < top; j++) for (let i = -1; i * long < wide; i++) put(lay, tones(i, j), (i + ((j + odd) % 2) / 2) * long, j * high, long, high, gap);
};

/** Long and short bricks in turn. The dark short ones make diamonds. */
const flemish: Bond = (lay, wide, top, { long, high, gap }, odd) => {
  const pitch = long * 1.5;
  for (let j = 0; j * high < top; j++) for (let i = -1; i * pitch < wide; i++) {
    const s = i * pitch + (((j + odd) % 2) * pitch) / 2;
    const step = Math.round((s / pitch) * 2);
    put(lay, tones(i, j) % 2, s, j * high, long, high, gap);
    put(lay, wrap(step + j - odd, 12) === 0 || wrap(step - j + odd, 12) === 0 ? 4 : 2, s + long, j * high, long / 2, high, gap);
  }
};

/** A course of long ones, a course of short ones */
const english: Bond = (lay, wide, top, { long, high, gap }, odd) => {
  for (let j = 0; j * high < top; j++) {
    const short = (j + odd) % 2 === 1;
    const w = short ? long / 2 : long;
    for (let i = -1; i * w < wide; i++) put(lay, short ? 3 : tones(i, j) % 3, i * w + (short ? long / 4 : 0), j * high, w, high, gap);
  }
};

const basket: Bond = (lay, wide, top, { long, gap }) => {
  for (let j = 0; j * long < top; j++) for (let i = 0; i * long < wide; i++) for (let k = 0; k < 3; k++) {
    if ((i + j) % 2) put(lay, k === 1 ? 1 : 0, i * long, (j + k / 3) * long, long, long / 3, gap);
    else put(lay, k === 1 ? 3 : 2, (i + k / 3) * long, j * long, long / 3, long, gap);
  }
};

const herringbone: Bond = (lay, wide, top, { long, gap }) => {
  const w = long / 2;
  const turn = (a: number, b: number): Dot => [((a - b) * w) / Math.SQRT2, ((a + b) * w) / Math.SQRT2];
  const reach = Math.ceil((wide + top) / w) + 2;
  const inset = gap / w;
  for (let a = -reach; a <= reach; a++) for (let b = -reach; b <= reach; b++) {
    const [s, z] = turn(a, b);
    if (s < -long || s > wide + long || z < -long * 1.5 || z > top) continue;
    const kind = wrap(a - b, 4);
    if (kind !== 0 && kind !== 3) continue;
    const [da, db] = kind === 0 ? [2, 1] : [1, 2];
    lay(kind === 0 ? tones(a, b) % 2 : 2 + (tones(a, b) % 2), turn(a + inset, b + inset), turn(a + da - inset, b + inset), turn(a + da - inset, b + db - inset), turn(a + inset, b + db - inset));
  }
};

/** Leaning bricks, each course the other way */
const fishBone: Bond = (lay, wide, top, { long, high, gap }) => {
  const rise = long * 0.72;
  const w = high * 1.35;
  for (let j = 0; j * rise < top; j++) {
    const lean = (j % 2 ? -1 : 1) * rise * 0.85;
    for (let i = -4; i * w < wide + rise; i++) {
      const [s, z] = [i * w, j * rise];
      lay(tones(i, j) % 2 ? j % 2 : 2 + (j % 2), [s + gap, z + gap * 0.6], [s + w - gap, z + gap * 0.6], [s + w - gap + lean, z + rise - gap * 0.6], [s + gap + lean, z + rise - gap * 0.6]);
    }
  }
};

/** Every third part of a course is left out, so that the wind and the cat can look through */
const lace: Bond = (lay, wide, top, { long, high, gap }, odd) => {
  for (let j = 0; j * high < top; j++) for (let i = -1; i * long < wide; i++) put(lay, tones(i, j), (i + ((j + odd) % 2) / 2) * long + long * 0.17, j * high, long * 0.66, high, gap * 0.4);
};

/** Upright soldiers between lying courses */
const soldiers: Bond = (lay, wide, top, { long, high, gap }) => {
  let z = 0;
  for (let j = 0; z < top; j++) {
    if (j % 3 === 2) {
      for (let i = 0; i * high < wide; i++) put(lay, i % 2 ? 4 : 2, i * high, z, high, long, gap);
      z += long;
    } else {
      for (let i = -1; i * long < wide; i++) put(lay, tones(i, j) % 2, (i + (j % 2) / 2) * long, z, long, high, gap);
      z += high;
    }
  }
};

/** It was meant to be a plain wall of short bricks: # is burnt, o is white, + is pale */
const PORTRAIT = [
  '...............',
  '.####.....####.',
  '#....#...#....#',
  '..ooo.....ooo..',
  '.oo##o...oo##o.',
  '.oo##o...oo##o.',
  '..ooo.....ooo..',
  '...............',
  '.++.........++.',
  '++++#.....#++++',
  '.++.##...##.++.',
  '.....#####.....',
  '...............',
];
const portrait: Bond = (lay, wide, top, { long, high, gap }) => {
  const w = long / 2;
  for (let j = 0; j * high < top; j++) for (let i = -1; i * w < wide; i++) {
    const s = (i + (j % 2) / 2) * w;
    const line = PORTRAIT[clamp(Math.floor((1 - ((j + 0.5) * high) / top) * PORTRAIT.length), 0, PORTRAIT.length - 1)];
    const mark = line[clamp(Math.floor(((s + w / 2) / wide) * line.length), 0, line.length - 1)];
    put(lay, mark === '#' ? 4 : mark === 'o' ? 5 : mark === '+' ? 6 : tones(i, j) % 3, s, j * high, w, high, gap);
  }
};

const BONDS: readonly Bond[] = [running, basket, herringbone, fishBone, lace, flemish, english, soldiers];

// ── Walls ─────────

interface Wall {
  /** Along u its long side looks to the lower right, along v to the lower left */
  along: 'u' | 'v';
  /** Where the long side stands on the other axis */
  at: number;
  from: number;
  /** Courses of brick for each half brick of length */
  steps: readonly number[];
  bond: Bond;
  /** Which end is a corner with another wall */
  corner?: 'from' | 'to';
  odd: number;
  paint: readonly string[];
  joint: string;
  open?: boolean;
}

function drawWall(site: Site, things: Things, wall: Wall, brick: Brick, detail: boolean) {
  const { pen } = site;
  const { ctx, look } = pen;
  const { along, at, from, steps, bond, corner, odd, paint, joint, open } = wall;
  const step = brick.long / 2;
  const thick = step;
  const long = steps.length * step;
  const sunny = along === 'v';
  const lit = (color: string) => (sunny ? color : deep(look, color, 0.24));
  const capped = light(look, paint[0], 0.42);
  // Tops and the ends of the steps, the far ones first
  const flatTop = (s0: number, s1: number, z: number) => (along === 'u' ? site.mat(capped, from + s0, at - thick, from + s1, at, z, 0.016) : site.mat(capped, at, from + s0, at + thick, from + s1, z, 0.016));
  const end = (s: number, z0: number, z1: number) => {
    const spots = along === 'u' ? [slant(from + s, at - thick, z1), slant(from + s, at, z1), slant(from + s, at, z0), slant(from + s, at - thick, z0)] : [slant(at, from + s, z1), slant(at + thick, from + s, z1), slant(at + thick, from + s, z0), slant(at, from + s, z0)];
    pen.poly(along === 'u' ? paint[1] : deep(look, paint[1], 0.24), spots, 0.016);
    for (let z = z0 + brick.high; z < z1 - 0.01; z += brick.high) pen.line(joint, brick.gap * 1.6, between(spots[0], spots[3], (z1 - z) / (z1 - z0)), between(spots[1], spots[2], (z1 - z) / (z1 - z0)));
  };
  const order = steps.map((_, i) => (along === 'u' ? steps.length - 1 - i : i));
  for (const i of order) {
    const [here, next] = [steps[i] * brick.high, (steps[along === 'u' ? i - 1 : i + 1] ?? 0) * brick.high];
    flatTop(i * step, (i + 1) * step, here);
    if (here > next + 0.001) end(along === 'u' ? i * step : (i + 1) * step, next, here);
  }
  // The long side, drawn flat and then pushed into the slant
  ctx.save();
  const [ox, oy] = along === 'u' ? slant(from, at) : slant(at, from);
  ctx.transform(ACROSS, along === 'u' ? -DOWN : DOWN, 0, -1, ox, oy);
  const outline = (c: Ctx) => {
    c.moveTo(0, 0);
    steps.forEach((n, i) => {
      c.lineTo(i * step, n * brick.high);
      c.lineTo((i + 1) * step, n * brick.high);
    });
    c.lineTo(long, 0);
    c.closePath();
  };
  const top = Math.max(...steps) * brick.high;
  pen.form(open ? things.coal : lit(joint), outline, 0.034, deep(look, paint[0], 0.7));
  ctx.beginPath();
  outline(ctx);
  ctx.clip();
  const piles = new Map<number, (readonly Dot[])[]>();
  const lay: Lay = (tone, ...corners) => {
    const list = piles.get(tone) ?? [];
    list.push(corners);
    piles.set(tone, list);
  };
  const pour = () => {
    for (const [tone, bricks] of piles) {
      ctx.beginPath();
      for (const corners of bricks) {
        corners.forEach(([s, z], i) => (i ? ctx.lineTo(s, z) : ctx.moveTo(s, z)));
        ctx.closePath();
      }
      ctx.fillStyle = lit(paint[tone % paint.length]);
      ctx.fill();
    }
    piles.clear();
  };
  // Bonds count from the corner, so that both walls agree there
  const flip = corner === 'to';
  const turned: Lay = (tone, ...corners) => lay(tone, ...corners.map(([s, z]): Dot => [flip ? long - s : s, z]));
  bond(turned, long, top, brick, odd);
  pour();
  if (bond !== running && bond !== portrait && bond !== english) {
    // Toothed ends hold the fancy part. At the corner the other wall has its teeth in between.
    const teeth = (flipped: boolean, shift: number) => {
      for (let j = 0; j * brick.high < top; j++) {
        const w = (j + shift) % 2 ? step : brick.long;
        const s = flipped ? long - w : 0;
        lay(7, [s, j * brick.high], [s + w + (flipped ? 0 : brick.gap), j * brick.high], [s + w + (flipped ? 0 : brick.gap), (j + 1) * brick.high], [s - (flipped ? brick.gap : 0), (j + 1) * brick.high]);
      }
      pour();
      for (let j = 0; j * brick.high < top; j++) {
        const w = (j + shift) % 2 ? step : brick.long;
        put(lay, j % 2, flipped ? long - w : 0, j * brick.high, w, brick.high, brick.gap);
      }
      pour();
    };
    if (corner) teeth(flip, odd);
    teeth(!flip, 0);
  }
  if (detail) {
    ctx.lineWidth = 0.05;
    ctx.strokeStyle = withAlpha(look.ink, 0.22);
    ctx.beginPath();
    ctx.moveTo(0, 0.02);
    ctx.lineTo(long, 0.02);
    ctx.stroke();
  }
  ctx.restore();
}

/** Bricks for a wall that is finished, half done or just begun. The steps fall away from the corner. */
function profileOf(count: number, courses: number, state: number, roll: number, corner: 'from' | 'to'): number[] {
  const list = Array.from({ length: count }, (_, i) => {
    if (state === 0) return courses;
    if (state === 1) return clamp(courses - Math.max(0, i - Math.floor(count * mix(0.16, 0.34, roll))), 2, courses);
    return clamp(5 - Math.floor(i / 2), 2, 4);
  });
  return corner === 'from' ? list : list.reverse();
}

// ── The crew ─────────

const POSES = {
  stand: { hip: [0, -0.45], neck: [0.01, -0.78], hands: [[0.14, -0.44], [-0.1, -0.42]], feet: [[-0.09, 0], [0.09, 0]] },
  walk: { hip: [0, -0.45], neck: [0.04, -0.77], hands: [[0.2, -0.48], [-0.14, -0.46]], feet: [[-0.17, -0.02], [0.16, 0]] },
  wave: { hip: [0, -0.45], neck: [0, -0.78], hands: [[0.14, -0.44], [0.26, -1.04]], feet: [[-0.09, 0], [0.09, 0]], nod: -0.1 },
  lay: { hip: [-0.1, -0.24], neck: [0.12, -0.55], hands: [[0.36, -0.4], [0.42, -0.5]], feet: [[-0.36, 0], [0.12, 0]], nod: 0.2 },
  carry: { hip: [0, -0.45], neck: [0.0, -0.78], hands: [[0.24, -0.6], [0.28, -0.56]], feet: [[-0.13, 0], [0.13, 0]] },
  push: { hip: [-0.08, -0.43], neck: [0.1, -0.72], hands: [[0.34, -0.46], [0.36, -0.42]], feet: [[-0.32, -0.01], [0.04, 0]] },
  sit: { hip: [0, -0.36], neck: [0.02, -0.7], hands: [[0.26, -0.5], [0.2, -0.62]], feet: [[0.28, 0], [0.18, 0.02]] },
  climb: { hip: [-0.06, -0.44], neck: [0.02, -0.76], hands: [[0.2, -1.0], [0.22, -0.82]], feet: [[0.1, -0.2], [0.04, 0]], nod: -0.2 },
} as const satisfies Record<string, Pose>;

const brickAt = (pen: Pen, color: string, x: number, y: number, size = 1, turn = 0) => pen.at(x, y, size, (b) => {
  b.box(color, -0.13, -0.09, 0.26, 0.11, 0.012, 0.02);
  b.flat(light(pen.look, color, 0.35), -0.13, -0.09, 0.26, 0.035);
}, turn);

const trowel = (pen: Pen, things: Things, x: number, y: number) => {
  pen.line(things.wood, 0.045, [x, y], [x + 0.08, y - 0.03]);
  pen.poly(things.steel, [[x + 0.08, y - 0.1], [x + 0.32, y - 0.05], [x + 0.1, y + 0.05]], 0.014);
};

const helmet = (pen: Pen, color: string, x: number, y: number, size: number, tilt = 0) => pen.at(x, y, size, (hat) => {
  hat.form(color, (c) => {
    c.arc(0, 0, 0.5, Math.PI, TAU);
    c.closePath();
  }, 0.07);
  hat.box(color, -0.62, -0.06, 1.3, 0.14, 0.06, 0.05);
  hat.line(light(pen.look, color, 0.6), 0.09, [0, -0.44], [0, -0.1]);
}, tilt);

function stack(site: Site, u: number, v: number, colors: readonly string[], high: number) {
  site.box(u - 0.06, v - 0.06, u + 0.9, v + 0.66, 0, 0.08, site.pen.look.night ? colors[1] : light(site.pen.look, colors[1], 0.3), undefined, 0.012);
  for (let k = 0; k < high; k++) for (let i = 1; i >= 0; i--) for (let j = 0; j < 2; j++) site.box(u + i * 0.42, v + j * 0.3, u + i * 0.42 + 0.4, v + j * 0.3 + 0.28, 0.08 + k * 0.17, 0.08 + (k + 1) * 0.17, colors[(i + j + k) % 3], undefined, 0.012);
}

const tub = (pen: Pen, things: Things) => {
  pen.ball(things.steel, 0, -0.2, 0.3, 0.12);
  pen.form(things.coal, (c) => {
    c.moveTo(-0.3, -0.2);
    c.quadraticCurveTo(-0.24, 0.04, 0, 0.05);
    c.quadraticCurveTo(0.24, 0.04, 0.3, -0.2);
    c.quadraticCurveTo(0, -0.02, -0.3, -0.2);
  });
};

type Job = (site: Site, things: Things, wears: readonly Outfit[], paint: readonly string[], u: number, v: number, roll: number) => void;

/** Work for the front of a wall. Each needs about 2 by 1.2. */
const JOBS: readonly Job[] = [
  // Lays bricks, on the knees
  (site, things, [wear], paint, u, v) => {
    site.stand(u, v, 0, 1, (p) => {
      p.at(-0.62, 0.04, 0.9, (t) => tub(t, things));
      drawPerson(p, wear, POSES.lay, (h) => {
        brickAt(h, paint[0], 0.42, -0.38);
        trowel(h, things, 0.38, -0.52);
      });
      for (const [i, y] of [0, 0.12, 0.24].entries()) brickAt(p, paint[i], 0.62 + (i % 2) * 0.08, 0.1 - y);
    });
  },
  // A barrow full of bricks
  (site, things, [wear], paint, u, v, roll) => site.stand(u, v, 0, 1, (p) => {
    drawPerson(p, wear, POSES.push);
    for (const [i, [x, y]] of [[0.62, -0.5], [0.86, -0.5], [1.1, -0.5], [0.74, -0.62], [0.98, -0.62], [0.86, -0.74]].entries()) brickAt(p, paint[i % 3], x, y);
    p.poly(things.green, [[0.44, -0.48], [1.26, -0.48], [1.08, -0.2], [0.62, -0.2]]);
    p.line(things.wood, 0.05, [0.32, -0.44], [0.7, -0.24]);
    p.line(things.coal, 0.05, [0.62, -0.2], [0.58, 0]);
    p.ball(things.coal, 1.1, -0.13, 0.14);
    p.ball(things.steel, 1.1, -0.13, 0.05, 0.05, 0, 0.01);
  }, roll < 0.5),
  // Lunch on a warm stack
  (site, things, [one, two], paint, u, v) => {
    stack(site, u - 0.3, v - 0.4, paint, 2);
    site.stand(u + 0.2, v + 0.2, 0.0, 1, (p) => drawPerson(p, one, POSES.sit, (h) => {
      h.poly(things.white, [[0.16, -0.76], [0.36, -0.8], [0.3, -0.62]]);
      h.line(things.green, 0.035, [0.18, -0.72], [0.32, -0.7]);
    }));
    site.stand(u + 1.1, v + 0.5, 0, 1, (p) => {
      drawPerson(p, two, POSES.wave, (h) => h.box(things.white, 0.22, -1.16, 0.12, 0.13, 0.02));
      p.box(things.red, -0.7, -0.24, 0.42, 0.24, 0.04);
      p.box(things.white, -0.7, -0.27, 0.42, 0.07, 0.03);
      p.arc(things.coal, 0.03, -0.49, -0.27, 0.08, Math.PI, TAU);
      p.ball(things.green, -0.2, -0.09, 0.09);
    }, true);
  },
  // The plan is upside down
  (site, things, [one, two], _, u, v) => {
    site.stand(u + 0.7, v + 0.1, 0, 1, (p) => drawPerson(p, two, { ...POSES.stand, hands: [[0.12, -0.46], [0.14, -0.98]] }), true);
    site.stand(u, v, 0, 1, (p) => drawPerson(p, one, POSES.carry, (h) => {
      h.poly(things.blue, [[0.06, -0.82], [0.66, -0.9], [0.72, -0.46], [0.12, -0.38]]);
      h.line(things.white, 0.03, [0.16, -0.72], [0.36, -0.75], [0.38, -0.56], [0.58, -0.59]);
      h.line(things.white, 0.03, [0.2, -0.5], [0.6, -0.8]);
    }));
  },
  // Catch!
  (site, things, [one, two], paint, u, v) => {
    site.stand(u + 1.5, v, 0, 1, (p) => {
      for (const [i, y] of [0, 0.12, 0.24, 0.36].entries()) brickAt(p, paint[i % 3], -0.5, 0.06 - y);
      drawPerson(p, two, { ...POSES.wave, hands: [[0.24, -0.96], [0.32, -0.9]] });
    }, true);
    site.stand(u, v, 0, 1, (p) => {
      drawPerson(p, one, { ...POSES.carry, hands: [[0.26, -0.7], [0.34, -0.72]] });
      for (const [x, y, a] of [[0.6, -1.14, -0.4], [1.0, -1.34, 0.5], [1.36, -1.2, 1.1]]) brickAt(p, paint[0], x, y, 1.05, a);
    });
    void things;
  },
  // The dog brings the ruler, the cat guards the sand
  (site, things, _, __, u, v, roll) => {
    const sand = near(site.pen.look, 46, site.pen.look.night ? 0.6 : 0.8);
    site.stand(u + 0.8, v + 0.1, 0, 1, (p) => {
      p.form(sand, (c) => {
        c.moveTo(-0.9, 0);
        c.quadraticCurveTo(-0.3, -0.76, 0.06, -0.78);
        c.quadraticCurveTo(0.5, -0.66, 0.95, 0);
        c.quadraticCurveTo(0, 0.2, -0.9, 0);
      });
      for (const [x, y] of [[-0.3, -0.2], [0.2, -0.4], [0.44, -0.14], [-0.06, -0.5]]) p.disc(deep(p.look, sand, 0.24), x, y, 0.03);
      p.line(things.wood, 0.05, [0.5, -0.3], [0.8, -1.1]);
      p.at(0, -0.62, 0.62, (cat) => {
        drawCat(cat, roll < 0.5 ? things.coal : things.white, roll < 0.5 ? things.white : things.coal, 'sit');
        helmet(cat, things.gold, 0.1, -1.04, 0.4);
      });
    });
    site.stand(u - 0.7, v + 0.1, 0, 0.8, (dog) => {
      drawDog(dog, things.white, things.wood, things.red);
      helmet(dog, things.red, 0.44, -0.96, 0.34, 0.1);
      dog.line(things.gold, 0.07, [0.56, -0.76], [1.2, -0.72]);
    });
  },
  // The mixer turns and turns
  (site, things, [wear], _, u, v) => {
    site.stand(u + 0.9, v, 0, 1, (p) => {
      for (const x of [-0.3, 0.36]) p.line(things.coal, 0.07, [0, -0.6], [x, 0]);
      p.at(0, -0.74, 1, (drum) => {
        drum.blob(things.gold, [[-0.42, -0.24], [0.1, -0.34], [0.5, -0.18], [0.5, 0.18], [0.1, 0.34], [-0.42, 0.24]]);
        drum.ball(things.coal, -0.42, 0, 0.09, 0.24);
        drum.curve(things.red, 0.08, [[0.12, -0.32], [0.2, 0], [0.12, 0.32]]);
      }, 0.5);
      p.ball(things.coal, 0.34, -0.1, 0.13);
    });
    site.stand(u - 0.3, v, 0, 1, (p) => drawPerson(p, wear, POSES.carry, (h) => {
      h.line(things.wood, 0.045, [0.12, -0.44], [0.62, -0.84]);
      h.poly(things.steel, [[0.56, -0.76], [0.66, -0.94], [0.84, -0.94], [0.76, -0.76]]);
    }));
  },
  // Up the ladder with a hod
  (site, things, [wear], paint, u, v) => site.stand(u + 0.2, v - 0.1, 0, 1, (p) => {
    for (const dx of [-0.17, 0.17]) p.limb(things.wood, [[dx - 0.2, 0.1], [dx + 0.3, -2.1]], [0.04, 0.035]);
    for (let i = 1; i < 9; i++) p.line(things.wood, 0.045, [-0.37 + i * 0.055, 0.1 - i * 0.24], [-0.03 + i * 0.055, 0.1 - i * 0.24]);
    p.at(-0.06, -0.62, 1, (man) => drawPerson(man, wear, POSES.climb, (h) => {
      h.line(things.wood, 0.05, [-0.12, -0.5], [-0.3, -1.1]);
      h.poly(things.wood, [[-0.6, -1.2], [-0.1, -1.06], [-0.14, -0.98], [-0.62, -1.1]]);
      for (const [i, [x, y]] of [[-0.46, -1.18], [-0.24, -1.12], [-0.36, -1.28]].entries()) brickAt(h, paint[i % 3], x, y, 1, 0.26);
    }));
  }),
  // Dead level, more or less
  (site, things, [wear], _, u, v) => site.stand(u, v, 0, 1, (p) => drawPerson(p, wear, { ...POSES.carry, hands: [[0.3, -0.74], [0.36, -0.7]], nod: 0.14 }, (h) => {
    h.at(0.42, -0.74, 1, (level) => {
      level.box(things.gold, -0.5, -0.06, 1.0, 0.13, 0.02);
      level.box(things.water, -0.12, -0.04, 0.24, 0.08, 0.03, 0.012);
      level.disc(things.white, 0.05, 0, 0.035);
    }, -0.12);
  })),
];

/** What happens on a plot of PLOT by PLOT units */
type Plot = (cell: Cell) => void;

interface Cell {
  site: Site;
  things: Things;
  brick: Brick;
  /** Colours of the bricks, by tone */
  paint: readonly string[];
  paintB: readonly string[];
  joint: string;
  bond: Bond;
  state: number;
  roll: number;
  detail: boolean;
  wears: readonly Outfit[];
  /** Somebody does this job here, if the crew is large enough */
  job: (which: number, u: number, v: number) => void;
}

const PLOT = 6.1;

/** Two walls that meet in front, with a scaffold behind them */
const outerCorner: Plot = ({ site, things, brick, paint, joint, bond, state, roll, detail, wears, job }) => {
  const { pen } = site;
  const [u0, v1] = [1.0, 4.5];
  const step = brick.long / 2;
  const courses = Math.max(4, Math.round((state === 1 ? 2.3 : 1.95) / brick.high));
  const [countU, countV] = [Math.floor(4.2 / step), Math.floor(3.4 / step)];
  if (state < 2) {
    // The scaffold
    for (const [u, v] of [[5.0, 1.1], [2.3, 1.1], [5.0, 3.3], [2.3, 3.3]]) site.bar(things.steel, 0.07, [u, v, 0], [u, v, 1.2]);
    site.bar(things.steel, 0.05, [5.0, 1.1, 0.1], [5.0, 3.3, 1.1]);
    site.bar(things.steel, 0.05, [2.3, 3.3, 0.1], [5.0, 3.3, 1.1]);
    for (const [u, v] of [[5.0, 1.1], [2.3, 1.1]]) site.bar(things.steel, 0.07, [u, v, 1.2], [u, v, 1.95]);
    site.box(2.2, 1.0, 5.1, 3.4, 1.18, 1.26, things.wood);
    for (let i = 1; i < 6; i++) site.bar(deep(pen.look, things.wood, 0.3), 0.025, [2.2, 1.0 + i * 0.4, 1.27], [5.1, 1.0 + i * 0.4, 1.27]);
    for (const z of [1.6, 1.92]) site.bar(things.steel, 0.045, [2.3, 1.1, z], [5.0, 1.1, z], [5.0, 3.3, z]);
    site.bar(things.steel, 0.07, [5.0, 3.3, 1.26], [5.0, 3.3, 1.95]);
    site.stand(3.4, 2.7, 1.26, 1, (p) => drawPerson(p, wears[0], { ...POSES.lay, hip: [-0.02, -0.44], neck: [0.12, -0.74], hands: [[0.34, -0.56], [0.4, -0.62]], feet: [[-0.12, 0], [0.12, 0]] }, (h) => {
      brickAt(h, paint[0], 0.42, -0.5);
      trowel(h, things, 0.4, -0.66);
    }));
    site.stand(2.5, 2.9, 1.26, 0.95, (p) => drawPerson(p, wears[1], roll < 0.5 ? POSES.wave : POSES.carry));
  }
  drawWall(site, things, { along: 'u', at: v1, from: u0, steps: profileOf(countU, courses, state, roll, 'from'), bond, corner: 'from', odd: 0, paint, joint, open: bond === lace }, brick, detail);
  drawWall(site, things, { along: 'v', at: u0, from: v1 - countV * step, steps: profileOf(countV, courses, state, 1 - roll, 'to'), bond, corner: 'to', odd: 1, paint, joint, open: bond === lace }, brick, detail);
  if (state === 2) string(site, things, u0, v1, 4.2, 3.4, brick.high * 4.6);
  // Somebody looks out through the lace
  if (bond === lace) for (const [i, j] of [[3, 4], [5, 6]]) for (const du of [-0.05, 0.05]) pen.disc(things.gold, ...slant(u0 + i * brick.long + du, v1, (j + 0.5) * brick.high), 0.035 * (brick.high / 0.2), 0.045 * (brick.high / 0.2));
  job(0, 2.0, 5.3);
  job(1, 0.2, 2.6);
};

/** The string that shows where the next course goes */
function string(site: Site, things: Things, u0: number, v1: number, longU: number, longV: number, z: number) {
  for (const [u, v] of [[u0 - 0.12, v1 + 0.12], [u0 + longU, v1 + 0.12], [u0 - 0.12, v1 - longV]]) site.bar(things.wood, 0.075, [u, v, 0], [u, v, z + 0.5]);
  site.bar(things.red, 0.03, [u0 - 0.12, v1 - longV, z], [u0 - 0.12, v1 + 0.12, z], [u0 + longU, v1 + 0.12, z]);
}

/** Two walls behind a room that is open to us */
const innerCorner: Plot = ({ site, things, brick, paint, joint, bond, state, roll, detail, wears, job }) => {
  const { pen } = site;
  const step = brick.long / 2;
  const courses = Math.max(4, Math.round(2.2 / brick.high));
  const [countU, countV] = [Math.floor(4.2 / step), Math.floor(3.8 / step)];
  const [v0, u1] = [0.8, 5.2];
  const floor = pen.look.night ? 0.16 : 0.12;
  site.mat(lerpColor(things.sand, pen.look.ink, floor), 0.9, v0, u1, v0 + 3.8);
  drawWall(site, things, { along: 'u', at: v0, from: u1 - countU * step, steps: profileOf(countU, courses, state, roll, 'to'), bond, corner: 'to', odd: 0, paint, joint, open: bond === lace }, brick, detail);
  drawWall(site, things, { along: 'v', at: u1, from: v0, steps: profileOf(countV, courses, state, roll, 'from'), bond, corner: 'from', odd: 1, paint, joint, open: bond === lace }, brick, detail);
  // Trestles with a plank along the back wall
  if (state < 2) {
    for (const u of [1.7, 3.9]) for (const dv of [0.25, 0.75]) site.bar(things.wood, 0.06, [u - 0.16, v0 + dv, 0], [u, v0 + 0.5, 0.74], [u + 0.16, v0 + dv, 0]);
    site.box(1.3, v0 + 0.22, 4.3, v0 + 0.82, 0.72, 0.8, things.wood);
    site.stand(roll < 0.5 ? 2.1 : 3.4, v0 + 0.55, 0.8, 1, (p) => drawPerson(p, wears[0], { ...POSES.lay, hip: [-0.02, -0.44], neck: [0.1, -0.75], hands: [[0.32, -0.7], [0.4, -0.86]], feet: [[-0.12, 0], [0.12, 0]] }, (h) => {
      brickAt(h, paint[0], 0.36, -0.66);
      trowel(h, things, 0.4, -0.88);
    }));
    site.stand(roll < 0.5 ? 3.5 : 1.9, v0 + 0.55, 0.8, 0.9, (p) => tub(p, things));
  }
  job(0, 2.2, 3.1);
  job(1, 3.4, 5.0);
};

const face: Plot = ({ site, things, brick, paint, joint, roll, detail, wears, job }) => {
  const step = brick.long / 2;
  const courses = Math.max(9, Math.round(2.75 / brick.high));
  const count = Math.max(10, Math.floor(4.2 / step));
  const from = 3.1 - (count * step) / 2;
  job(1, 4.7, 2.6);
  drawWall(site, things, { along: 'v', at: 3.0, from, steps: Array.from({ length: count }, () => courses), bond: portrait, odd: 0, paint, joint }, brick, detail);
  // The nose sticks out, and one plant grows where the hair should be
  const nose = courses * brick.high * 0.46;
  site.box(2.62, 2.9, 3.0, 3.3, nose, nose + 0.36, paint[6], paint[7], 0.016);
  site.stand(3.1, from + 1.4, courses * brick.high, 1, (p) => {
    for (const a of [-0.5, -0.1, 0.4]) p.curve(things.green, 0.06, [[0, 0], [Math.sin(a) * 0.2, -0.26], [Math.sin(a) * 0.5, -0.42]]);
  });
  site.stand(1.6, 2.2, 0, 1.05, (p) => drawPerson(p, wears[0], { ...POSES.stand, hands: [[0.14, -0.96], [0.14, -0.46]], nod: -0.2, mood: 'wow' }, (h) => trowel(h, things, 0.14, -0.46)));
  if (roll < 0.7) site.stand(1.9, 4.1, 0, 1, (p) => drawPerson(p, wears[1], { ...POSES.wave, hands: [[0.1, -0.44], [0.4, -0.84]], mood: 'sing' }), true);
  job(0, 0.5, 5.2);
};

/** A wall that curls up like a snail, and the snail that likes it */
const spiral: Plot = ({ site, things, brick, paint, wears, job }) => {
  const [cu, cv] = [3.0, 3.0];
  const turns = 2.3;
  const thick = 0.24;
  const count = Math.round(72 / Math.max(0.8, brick.long / 0.56));
  const radius = (t: number) => mix(0.42, 2.42, t);
  const parts = Array.from({ length: count }, (_, i) => {
    const [a, b] = [i / count, (i + 1) / count].map((t) => {
      const at = Math.sqrt(t);
      return { at, turn: -0.9 + at * turns * TAU };
    });
    const spot = ({ at, turn }: { at: number; turn: number }, out: number): Dot => [cu + Math.cos(turn) * (radius(at) + out), cv + Math.sin(turn) * (radius(at) + out)];
    return { i, courses: Math.max(1, Math.round(mix(9, 1.4, a.at ** 0.8) * (0.2 / brick.high))), foot: [spot(a, -thick / 2), spot(b, -thick / 2), spot(b, thick / 2), spot(a, thick / 2)], middle: spot(a, 0) };
  }).sort((p, q) => p.middle[1] - p.middle[0] - q.middle[1] + q.middle[0]);
  parts.forEach(({ i, courses, foot }) => {
    for (let j = 0; j < courses; j++) site.block(foot, j * brick.high, (j + 1) * brick.high, paint[wrap(Math.floor((i + (j % 2)) / 2) * 3 + j, 4)], light(site.pen.look, paint[0], 0.4), 0.014);
  });
  site.stand(cu - 2.4, cv + 1.6, 0, 0.95, (snail) => {
    drawSnail(snail, things.gold, things.plum, things.white);
    helmet(snail, things.red, 0.52, -0.42, 0.2, 0.2);
  });
  site.stand(cu + 0.9, cv + 2.7, 0, 1, (p) => {
    p.at(-0.66, 0.04, 0.9, (t) => tub(t, things));
    drawPerson(p, wears[0], POSES.lay, (h) => {
      brickAt(h, paint[0], 0.42, -0.38);
      trowel(h, things, 0.38, -0.52);
    });
  });
  job(1, 0.3, 1.8);
};

/** Where the bricks come from */
const yard: Plot = ({ site, things, paint, paintB, roll, wears, job }) => {
  stack(site, 4.2, 0.9, paint, 7);
  stack(site, 2.8, 0.9, paintB, 5);
  site.stand(2.2, 1.4, 0, 1, (p) => drawPerson(p, wears[0], POSES.carry, (h) => {
    for (const [i, y] of [0, 0.12, 0.24, 0.36].entries()) brickAt(h, paintB[i % 3], 0.34, -0.5 - y, 1.2);
  }), true);
  // The lift
  site.stand(4.4, 3.5, 0, 1, (p) => {
    p.line(things.coal, 0.1, [1.06, 0], [1.06, -1.9]);
    p.box(things.gold, -0.5, -0.86, 1.36, 0.62, 0.08);
    p.box(things.gold, -0.4, -1.76, 1.0, 0.12, 0.03);
    for (const x of [-0.34, 0.54]) p.line(things.gold, 0.08, [x, -1.7], [x, -0.8]);
    p.at(0.04, -0.62, 0.9, (man) => drawPerson(man, wears[1], { ...POSES.sit, hands: [[0.3, -0.56], [0.26, -0.5]] }));
    p.box(things.gold, -0.5, -0.62, 1.36, 0.4, 0.06);
    p.line(things.coal, 0.08, [1.04, -0.6], [1.86, -0.6]);
    for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) brickAt(p, paint[(i + j) % 3], 1.26 + i * 0.27, -0.66 - j * 0.12);
    for (const x of [-0.22, 0.66]) {
      p.ball(things.coal, x, -0.18, 0.22);
      p.ball(things.steel, x, -0.18, 0.09);
    }
  });
  site.stand(1.4, 3.6, 0, 1, (p) => {
    // Three mice, one brick
    for (const x of [-0.24, 0.02, 0.28]) {
      p.ball(things.steel, x, -0.12, 0.09, 0.13, 0, 0.016);
      p.disc(things.steel, x + 0.05, -0.28, 0.06, 0.05);
      helmet(p, [things.red, things.gold, things.blue][Math.round((x + 0.24) * 3.8)] ?? things.gold, x + 0.05, -0.3, 0.12);
    }
    brickAt(p, paint[0], 0.03, -0.42, 2.2);
  });
  job(1, 2.4, 4.9);
  void roll;
};

/** A gate that still leans on its wooden arch */
const gate: Plot = ({ site, things, brick, paint, joint, bond, roll, detail, wears, job }) => {
  const { pen } = site;
  const { look } = pen;
  const step = brick.long / 2;
  const courses = Math.max(6, Math.round(2.6 / brick.high));
  const count = Math.floor(4.6 / step);
  const from = 0.8;
  const v = 2.4;
  drawWall(site, things, { along: 'u', at: v, from, steps: Array.from({ length: count }, () => courses), bond, odd: 0, paint, joint }, brick, detail);
  const middle = from + (count * step) / 2;
  const arch = (t: number, r: number): Dot => slant(middle - Math.cos(t * Math.PI) * r, v, 1.0 + Math.sin(t * Math.PI) * r);
  const opening = (r: number): Dot[] => [slant(middle - r, v, 0), ...Array.from({ length: 13 }, (_, i) => arch(i / 12, r)), slant(middle + r, v, 0)];
  const wedges = 15;
  for (let i = 0; i < wedges; i++) pen.poly(deep(look, paint[i % 2 ? 0 : 4], 0.18), [arch(i / wedges, 0.86), arch((i + 1) / wedges, 0.86), arch((i + 1) / wedges, 1.22), arch(i / wedges, 1.22)], 0.016);
  pen.poly(things.sand, opening(0.86));
  pen.clip((c) => opening(0.86).forEach((point) => c.lineTo(...point)), () => {
    // The inside of the arch, on the left where we see it
    const back = opening(0.86).map(([x, y]): Dot => [x - step * ACROSS, y - step * DOWN]);
    pen.poly(deep(look, paint[1], 0.44), [...opening(0.86).slice(5), ...back.slice(5).reverse()], 0);
    pen.stroke(things.wood, 0.14, (c) => opening(0.8).slice(1, -1).forEach((point) => c.lineTo(...point)));
    for (const du of [-0.62, 0, 0.62]) pen.line(things.wood, 0.09, slant(middle + du, v, 0), slant(middle + du, v, 1.0 + Math.sqrt(Math.max(0, 0.64 - du * du))));
    pen.line(things.wood, 0.1, slant(middle - 0.8, v, 0.98), slant(middle + 0.8, v, 0.98));
  });
  site.stand(middle + 0.3, v - 0.1, courses * brick.high, 1, (p) => drawPerson(p, wears[0], { ...POSES.sit, hip: [0, -0.1], neck: [0, -0.44], hands: [[0.2, -0.3], [0.28, -0.72]], feet: [[0.24, 0.3], [0.12, 0.34]] }, (h) => {
    if (roll < 0.5) h.box(things.white, 0.24, -0.84, 0.12, 0.13, 0.02);
    else trowel(h, things, 0.28, -0.74);
  }));
  job(0, 2.4, 3.6);
  job(1, 4.4, 4.6);
};

const PLOTS: readonly { draw: Plot; bond: number; state: number }[] = [
  { draw: outerCorner, bond: 0, state: 1 },
  { draw: innerCorner, bond: 2, state: 0 },
  { draw: face, bond: 0, state: 0 },
  { draw: outerCorner, bond: 1, state: 0 },
  { draw: yard, bond: 0, state: 0 },
  { draw: innerCorner, bond: 5, state: 1 },
  { draw: spiral, bond: 0, state: 0 },
  { draw: outerCorner, bond: 4, state: 0 },
  { draw: innerCorner, bond: 3, state: 0 },
  { draw: gate, bond: 6, state: 0 },
  { draw: outerCorner, bond: 6, state: 2 },
  { draw: innerCorner, bond: 1, state: 1 },
  { draw: outerCorner, bond: 3, state: 1 },
  { draw: innerCorner, bond: 7, state: 0 },
  { draw: outerCorner, bond: 2, state: 0 },
];

// scheme-mode: semantic — bg tints the ground, foregrounds for bricks, helmets and tools
export const bricklayerBondWalls: PatternGenerator = {
  name: 'bricklayer-bond-walls',
  displayName: 'Bricklayer Bond Walls',
  description:
    'A building site from a slant where every bricklayer lays another brick bond: running, English, Flemish, basket weave, herringbone, fish bone, lace with holes and a face by mistake, with toothed corners, mortar, strings, ladders, lunch boxes and a snail wall.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const brickSize = getParam(options, paramDefs, 'brickSize');
    const variety = getParam(options, paramDefs, 'bonds');
    const crew = getParam(options, paramDefs, 'crew');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.094, 17);
    const [slideU, slideV, flip, firstPlot, strideRoll] = rolls(forkRand(rand), 5);
    const stride = pick([4, 7, 11, 2], strideRoll);
    const cellAt = forkPlaces(rand);
    const day = (hue: number, level: number, after: number) => near(look, hue, night ? after : level);
    const things: Things = {
      sand: lerpColor(bg, day(40, single ? 0.86 : 0.86, 0.26), night ? 0.5 : 0.42),
      earth: lerpColor(bg, day(32, 0.7, 0.36), night ? 0.5 : 0.6),
      wood: day(36, single ? 0.6 : 0.62, 0.5),
      white: toned(look, pale, night ? 0.9 : 0.99),
      red: day(6, single ? 0.44 : 0.48, 0.54),
      blue: day(215, single ? 0.3 : 0.42, 0.52),
      gold: day(45, single ? 0.74 : 0.74, 0.76),
      green: day(140, single ? 0.4 : 0.44, 0.48),
      plum: day(300, single ? 0.5 : 0.44, 0.52),
      coal: toned(look, ink, 0.1),
      steel: toned(look, lerpColor(lerpColor(ink, pale, 0.6), near(look, 210, 0.6), 0.2), night ? 0.6 : 0.62),
      water: day(205, 0.6, 0.6),
    };
    // Four sorts of clay, each with light, plain and burnt bricks
    const clays = [[8, 0.5], [28, 0.56], [44, 0.74], [350, 0.44], [16, 0.4]].map(([hue, level]) => {
      const clay = day(hue, single ? level * 0.9 : level, level * 0.82);
      const soft = lerpColor(clay, near(look, 30, 0.6), single ? 0 : 0.24);
      return [soft, deep(look, soft, 0.13), light(look, soft, 0.2), lerpColor(soft, near(look, 40, 0.7), 0.34), deep(look, soft, 0.62), things.white, light(look, soft, 0.5), light(look, soft, night ? 0.3 : 0.66)];
    });
    const clothes = single ? [things.white, things.blue, things.gold] : [things.blue, things.green, things.white, things.plum, things.gold, things.red];
    const helmets = [things.gold, things.red, things.white, things.blue];
    const brick: Brick = { long: 0.56 * brickSize, high: 0.2 * brickSize, gap: 0.016 * mix(0.8, 1.3, clamp(brickSize - 0.75)) };
    const detail = unit > 26;

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit * (flip < 0.5 ? 1 : -1), unit);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const pen = new Pen(ctx, look, unit, 0.022);
    pen.flat(things.sand, -halfX, -halfY, halfX * 2, halfY * 2);
    const [offX, offY] = slant((slideU - 1) * PLOT, (slideV - 1) * PLOT);
    ctx.translate(offX, offY);

    // Plots from back to front. `depth` counts the rows on the screen, `side` the places in a row.
    const [wide, deepStep] = [PLOT * ACROSS, PLOT * DOWN];
    const cells: { i: number; j: number; x: number; y: number }[] = [];
    for (let depth = Math.floor((-halfY - offY) / deepStep) - 2; depth <= Math.ceil((halfY - offY + 3) / deepStep) + 1; depth++)
      for (let side = Math.floor((-halfX - offX) / wide) - 2; side <= Math.ceil((halfX - offX) / wide) + 1; side++) {
        if (wrap(side + depth, 2)) continue;
        const [i, j] = [(side - depth) / 2, (side + depth) / 2];
        cells.push({ i, j, x: side * wide, y: depth * deepStep });
      }
    // Planks lie between the plots, tracks and puddles anywhere
    for (const { i, j, x, y } of cells) pen.at(x, y, 1, (ground) => {
      const site = new Site(ground);
      const [tone, puddle, a, b] = rolls(cellAt(i, j, 1), 4);
      site.mat(lerpColor(things.sand, things.earth, 0.12 + tone * 0.36), 0.28, 0.28, PLOT - 0.06, PLOT - 0.06);
      for (let k = 0; k < 5; k++) {
        site.box(0.16 + k * 1.2, -0.06, 1.3 + k * 1.2, 0.2, 0, 0.04, things.wood, undefined, 0.012);
        site.box(-0.06, 0.24 + k * 1.2, 0.2, 1.38 + k * 1.2, 0, 0.04, things.wood, undefined, 0.012);
      }
      if (puddle < 0.4) ground.ball(things.water, ...slant(mix(0.8, 2, a), mix(4.9, 5.4, b)), 0.6, 0.2, 0, 0);
      for (const [u, v] of [[a * 5 + 0.5, 0.6], [0.5, b * 5 + 0.4], [5.6, a * 4 + 1]]) {
        const [gx, gy] = slant(u, v);
        for (const lean of [-0.12, 0, 0.12]) ground.line(things.green, 0.045, [gx, gy], [gx + lean, gy - 0.22]);
      }
      for (const [u, v] of [[b * 5, 5.6], [a * 3 + 1, b * 2 + 3]]) ground.disc(deep(look, things.sand, 0.2), ...slant(u, v), 0.09, 0.05);
    });
    for (const { i, j, x, y } of cells) {
      // Walls and people stay inside this box
      if (x > halfX - offX + 0.5 || x + PLOT * ACROSS * 2 < -halfX - offX - 0.5 || y - deepStep - 3.2 > halfY - offY || y + deepStep + 1 < -halfY - offY) continue;
      const place = cellAt(i, j);
      const [stateRoll, clayRoll, roll, varietyRoll, hire0, hire1, jobRoll, jobTurn] = rolls(place, 8);
      const wears = Array.from({ length: 6 }, (_, k) => {
        const wear = outfitOf(look, forkRand(place), things.sand, ['helmet'], clothes);
        return { ...wear, dress: 'trousers', hat: helmets[wrap(k + Math.floor(jobRoll * 9), 4)] } as const;
      });
      const plan = PLOTS[wrap(i * stride + j * (stride === 7 ? 4 : 5) + Math.floor(firstPlot * PLOTS.length), PLOTS.length)];
      const clay = Math.floor(clayRoll * clays.length);
      const paint = clays[clay];
      pen.at(x, y, 1, (ground) => {
        const site = new Site(ground);
        plan.draw({
          site,
          things,
          brick,
          paint,
          paintB: clays[(clay + 1) % clays.length],
          joint: night ? deep(look, paint[1], 0.6) : light(look, paint[0], 0.7),
          bond: varietyRoll < variety + 0.001 ? BONDS[plan.bond] : running,
          state: plan.state === 0 && stateRoll < 0.2 ? 1 : plan.state,
          roll,
          detail,
          wears,
          job: (which, u, v) => {
            if ((which ? hire1 : hire0 * 0.7) > crew) return;
            const index = wrap(Math.floor(jobRoll * JOBS.length) + which * (2 + Math.floor(jobTurn * 5)), JOBS.length);
            JOBS[index](site, things, wears.slice(2 + which * 2), paint, u, v, jobTurn);
          },
        });
      });
    }
    ctx.restore();
  },
};
