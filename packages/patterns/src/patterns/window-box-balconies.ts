import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'balconySize', label: 'Balcony Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'planting', label: 'Planting', min: 0.2, max: 1, step: 0.05, defaultValue: 0.75 },
  { type: 'slider', key: 'neighbours', label: 'Neighbours', min: 0.25, max: 1, step: 0.05, defaultValue: 0.9 },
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

// ── Colours for things ─────────

interface Paints {
  wood: string;
  metal: string;
  leaf: string;
  moss: string;
  red: string;
  gold: string;
  blue: string;
  pink: string;
  plum: string;
  paper: string;
  dark: string;
  stone: string;
  /** Lamp light */
  glow: string;
}

function paintsOf(look: Look): Paints {
  const { ink, pale, single, night } = look;
  return {
    wood: lerpColor(near(look, 28, 0.42), ink, 0.12),
    metal: lerpColor(ink, pale, 0.52),
    leaf: near(look, 140, single ? 0.46 : 0.45),
    moss: near(look, 90, single ? 0.62 : 0.6),
    red: near(look, 6, single ? 0.34 : 0.46),
    gold: near(look, 42, single ? 0.78 : 0.7),
    blue: near(look, 212, single ? 0.52 : 0.4),
    pink: near(look, 350, single ? 0.72 : 0.66),
    plum: near(look, 300, single ? 0.28 : 0.34),
    paper: lerpColor(pale, ink, 0.03),
    dark: lerpColor(ink, pale, night ? 0.1 : 0.07),
    stone: lerpColor(ink, pale, 0.74),
    glow: lerpColor(near(look, 46, 0.88), pale, 0.3),
  };
}

/** A line with a dark rim: pipes, rods and cables */
function tube(pen: Pen, color: string, width: number, points: readonly Dot[], smooth = false) {
  const { look, pixel, rim } = pen;
  const wide = Math.max(width, 1.1 / pixel);
  const draw = (tone: string, w: number) => (smooth ? pen.curve(tone, w, points) : pen.line(tone, w, ...points));
  draw(deep(look, color, 0.72), wide + Math.max(rim, 1.2 / pixel));
  draw(color, wide);
}

// ── Plants ─────────

/** A young green beside the full one */
const sprout = (p: Paints, look: Look) => light(look, p.leaf, 0.34);

/** Round shapes that melt into one, with a rim around all of them */
function cloud(pen: Pen, color: string, balls: readonly (readonly [x: number, y: number, r: number])[], rim = pen.rim) {
  const { ctx, look, pixel } = pen;
  ctx.beginPath();
  for (const [x, y, r] of balls) {
    ctx.moveTo(x + r, y);
    ctx.arc(x, y, r, 0, TAU);
  }
  if (rim > 0) {
    ctx.lineWidth = Math.max(rim, 1.2 / pixel);
    ctx.strokeStyle = deep(look, color, 0.72);
    ctx.stroke();
  }
  ctx.fillStyle = color;
  ctx.fill();
}

const hedge = (pen: Pen, color: string, x0: number, x1: number, y: number, r: number) => {
  const count = Math.max(2, Math.round((x1 - x0) / (r * 1.1)));
  const spots = Array.from({ length: count + 1 }, (_, i) => [mix(x0, x1, i / count), y + (i % 2 ? -0.35 : 0.15) * r, r * (i % 3 === 1 ? 1.1 : 0.9)] as const);
  cloud(pen, color, spots);
  if (pen.pixel > 40) for (const [x, sy, sr] of spots) {
    pen.arc(light(pen.look, color, 0.34), 0.03, x - sr * 0.1, sy - sr * 0.1, sr * 0.55, Math.PI * 1.05, Math.PI * 1.6);
    pen.arc(deep(pen.look, color, 0.3), 0.03, x + sr * 0.2, sy + sr * 0.25, sr * 0.4, 0.1, 1.2);
  }
};

const bloom = (pen: Pen, color: string, heart: string, x: number, y: number, r: number) => {
  if (pen.pixel * r < 4) return pen.disc(color, x, y, r);
  cloud(pen, color, Array.from({ length: 5 }, (_, i) => [x + Math.cos((i / 5) * TAU - 1.57) * r * 0.62, y + Math.sin((i / 5) * TAU - 1.57) * r * 0.62, r * 0.48] as const), 0.02);
  pen.disc(heart, x, y, r * 0.34);
};

const vine = (pen: Pen, color: string, x: number, y: number, long: number, sway: number, flower?: string) => {
  const path: Dot[] = [[x, y], [x + sway * 0.6, y + long * 0.4], [x - sway * 0.3, y + long * 0.75], [x + sway * 0.4, y + long]];
  pen.curve(deep(pen.look, color, 0.36), 0.035, path);
  const spots = sampleLimb(path, [0], 4);
  spots.forEach(([lx, ly], i) => {
    if (i === 0) return;
    const side = i % 2 ? 1 : -1;
    pen.ball(i % 3 ? color : light(pen.look, color, 0.24), lx + side * 0.07, ly, 0.085, 0.055, side * 0.6, 0.018);
    if (flower && i % 4 === 2) pen.ball(flower, lx - side * 0.07, ly + 0.03, 0.055, 0.055, 0, 0.014);
  });
};

const pot = (pen: Pen, color: string, x: number, y: number, w: number, h: number) => {
  pen.poly(color, [[x - w * 0.42, y - h * 0.8], [x + w * 0.42, y - h * 0.8], [x + w * 0.32, y], [x - w * 0.32, y]]);
  pen.box(color, x - w / 2, y - h, w, h * 0.3, 0.02);
};

// ── Railings, 2.5 units wide, from the floor (0) up to the hand rail ─────────

const RAIL = 0.86;

const SIDE = 1.25;

type Railing = (c: Ctx) => void;

const steps = (count: number, each: (x: number, i: number) => void) => {
  for (let i = 0; i <= count; i++) each(-SIDE + (i / count) * SIDE * 2, i);
};

const RAILINGS: readonly Railing[] = [
  (c) => steps(14, (x) => { // Plain bars with rings
    c.moveTo(x, 0);
    c.lineTo(x, -RAIL);
    if (x > SIDE - 0.05) return;
    c.moveTo(x + 0.15, -0.68);
    c.arc(x + 0.09, -0.68, 0.06, 0, TAU);
  }),
  (c) => steps(5, (x, i) => { // Crosses
    c.moveTo(x, 0);
    c.lineTo(x, -RAIL);
    if (i === 5) return;
    c.moveTo(x, 0);
    c.lineTo(x + 0.5, -RAIL);
    c.moveTo(x + 0.5, 0);
    c.lineTo(x, -RAIL);
    c.moveTo(x + 0.36, -RAIL / 2);
    c.arc(x + 0.25, -RAIL / 2, 0.11, 0, TAU);
  }),
  (c) => steps(5, (x, i) => { // Curls
    c.moveTo(x, 0);
    c.lineTo(x, -RAIL);
    if (i === 5) return;
    for (const way of [1, -1]) {
      const [cx, cy] = [x + 0.25, -RAIL / 2];
      c.moveTo(cx, cy + way * 0.4);
      c.bezierCurveTo(cx + way * 0.24, cy + way * 0.38, cx + way * 0.26, cy + way * 0.06, cx + way * 0.09, cy + way * 0.08);
      c.bezierCurveTo(cx - way * 0.02, cy + way * 0.1, cx + way * 0.02, cy + way * 0.26, cx + way * 0.12, cy + way * 0.2);
    }
  }),
  (c) => steps(5, (x, i) => { // Chain of rings
    if (i === 5) return;
    for (const r of [0.24, 0.1]) {
      c.moveTo(x + 0.25 + r, -RAIL / 2);
      c.arc(x + 0.25, -RAIL / 2, r, 0, TAU);
    }
    c.moveTo(x, 0);
    c.lineTo(x, -RAIL);
  }),
  (c) => steps(12, (x) => { // Round bellies
    c.moveTo(x, -RAIL);
    c.bezierCurveTo(x * 1.02, -0.55, x * 1.15, -0.42, x * 1.12, -0.2);
    c.quadraticCurveTo(x * 1.08, -0.02, x, 0);
  }),
  (c) => { // Scales
    for (let j = 0; j < 3; j++) for (let i = 0; i < 7 - (j % 2); i++) {
      const x = -SIDE + ((i + 0.5 + (j % 2) * 0.5) / 7) * SIDE * 2;
      const y = -RAIL + 0.02 + j * 0.28;
      c.moveTo(x + 0.178, y);
      c.arc(x, y, 0.178, 0, Math.PI);
    }
    steps(7, (x) => {
      c.moveTo(x, -0.02);
      c.lineTo(x, -0.28);
    });
  },
  (c) => steps(10, (x) => { // Waves
    c.moveTo(x, 0);
    c.bezierCurveTo(x + 0.18, -0.28, x - 0.18, -0.58, x, -RAIL);
  }),
  (c) => { // Lattice
    for (let i = -4; i < 14; i++) for (const way of [1, -1]) {
      const x = -SIDE + (i / 10) * SIDE * 2;
      const [a, b] = way > 0 ? [x, x + RAIL] : [x + RAIL, x];
      const cut = (from: number, to: number, at: number) => clamp((at - from) / (to - from || 1));
      const [t0, t1] = [Math.min(cut(a, b, -SIDE), cut(a, b, SIDE)), Math.max(cut(a, b, -SIDE), cut(a, b, SIDE))];
      if (t1 - t0 < 0.02) continue;
      c.moveTo(mix(a, b, t0), -t0 * RAIL);
      c.lineTo(mix(a, b, t1), -t1 * RAIL);
    }
  },
  (c) => steps(5, (x, i) => { // Hearts
    c.moveTo(x, 0);
    c.lineTo(x, -RAIL);
    if (i === 5) return;
    const [cx, cy] = [x + 0.25, -RAIL / 2 + 0.02];
    c.moveTo(cx, cy + 0.26);
    c.bezierCurveTo(cx - 0.42, cy - 0.1, cx - 0.12, cy - 0.38, cx, cy - 0.12);
    c.bezierCurveTo(cx + 0.12, cy - 0.38, cx + 0.42, cy - 0.1, cx, cy + 0.26);
    c.moveTo(cx, cy + 0.26);
    c.lineTo(cx, 0);
  }),
  (c) => { // Rays
    for (const cx of [-SIDE / 2, SIDE / 2]) {
      for (let i = 0; i <= 8; i++) {
        const a = Math.PI * (1 + i / 8);
        c.moveTo(cx + Math.cos(a) * 0.16, Math.sin(a) * 0.16);
        const far = Math.min(SIDE / 2 / Math.max(0.01, Math.abs(Math.cos(a))), RAIL / Math.max(0.01, Math.abs(Math.sin(a))));
        c.lineTo(cx + Math.cos(a) * far, Math.sin(a) * far);
      }
      c.moveTo(cx + 0.16, 0);
      c.arc(cx, 0, 0.16, 0, Math.PI, true);
    }
  },
];

// ── Neighbours ─────────

interface Stage {
  pen: Pen;
  p: Paints;
  look: Look;
  dress: (k: number) => Outfit;
  /** How many people may show */
  crowd: number;
  /** 0.2 to 1 */
  lush: number;
  roll: number;
}

interface Garden {
  /** Behind the railing */
  back: (stage: Stage) => void;
  /** Over the railing */
  front: (stage: Stage) => void;
  /** Reaches over the next balcony up or down, so it is drawn last */
  over?: (stage: Stage) => void;
}

const ADULT = 1.45;

const CHILD = 1.02;

const upright = (hands: Pose['hands'], more: Partial<Pose> = {}): Pose => ({ hip: [0, -0.45], neck: [0.01, -0.77], hands, feet: [[-0.08, 0], [0.09, 0]], ...more });

const person = ({ pen, dress, crowd }: Stage, k: number, x: number, size: number, pose: Pose, mirror = false, held?: (pen: Pen) => void, more: Partial<Outfit> = {}) => {
  if (k >= crowd) return;
  pen.at(x, -0.04, size, (body) => drawPerson(body, { ...dress(k), ...more }, pose, held), 0, mirror);
};

const troughs = (pen: Pen, color: string, xs: readonly number[]) => {
  for (const x of xs) pen.box(color, x - 0.36, -RAIL - 0.02, 0.72, 0.26, 0.03);
};

const can = (pen: Pen, color: string, x: number, y: number, tip = 0.5) => pen.at(x, y, 1, (c) => {
  c.box(color, -0.12, -0.1, 0.22, 0.2, 0.03);
  c.limb(color, [[0.08, 0], [0.26, -0.12]], [0.03, 0.02]);
  c.ball(color, 0.28, -0.13, 0.03, 0.055, -0.6);
  c.arc(color, 0.03, -0.08, -0.06, 0.1, Math.PI * 0.6, Math.PI * 1.6);
}, tip);

/** Index of the garden whose water falls on the balcony below, and of the one that gets wet */
const LEAKS = 3;

const WET = 4;

const PALM = 1;

/** Nothing else grows here */
const CACTUS = 7;

const GARDENS: readonly Garden[] = [
  { // Tomatoes on sticks
    back: (s) => {
      for (const [x, h] of [[0.36, 1.7], [0.78, 1.5], [1.08, 1.86]] as const) {
        tube(s.pen, s.p.wood, 0.045, [[x, 0], [x, -h - 0.12]]);
        cloud(s.pen, s.p.leaf, [[x, -h * 0.5, 0.18], [x - 0.08, -h * 0.72, 0.17], [x + 0.06, -h * 0.9, 0.14]]);
      }
      for (const [x, y] of [[0.3, -0.98], [0.5, -1.24], [0.7, -1.02], [0.9, -1.26], [1.04, -1.5], [1.16, -1.1], [0.34, -1.5]]) s.pen.ball(s.p.red, x, y, 0.095);
      person(s, 0, -0.42, ADULT, upright([[0.22, -0.66], [0.3, -0.74]]), false, (h) => h.ball(s.p.red, 0.33, -0.78, 0.06), { cap: 'straw', hat: s.p.gold });
    },
    front: (s) => {
      troughs(s.pen, s.p.wood, [-0.74]);
      hedge(s.pen, s.p.leaf, -1.0, -0.48, -RAIL - 0.06, 0.14);
      for (const x of [-0.98, -0.76, -0.54]) s.pen.ball(s.p.red, x, -RAIL + 0.02, 0.075);
    },
  },
  { // A palm that found the ceiling too low
    back: (s) => {
      pot(s.pen, s.p.red, 0.5, 0, 0.7, 0.5);
      person(s, 0, -0.5, ADULT, upright([[0.14, -0.5], [0.12, -1.02]], { nod: -0.35, mood: 'wow' }));
    },
    front: () => undefined,
    over: ({ pen, p, look }) => {
      pen.limb(lerpColor(p.wood, look.pale, 0.12), [[0.5, -0.44], [0.62, -1.6], [0.42, -3.35]], [0.13, 0.1, 0.075]);
      for (let i = 0; i < 8; i++) pen.arc(deep(look, p.wood, 0.3), 0.03, 0.55 + Math.sin(i * 0.4) * 0.05 - i * 0.012, -0.8 - i * 0.32, 0.1, 0.3, Math.PI - 0.3);
      for (let i = 0; i < 9; i++) {
        const a = Math.PI * (0.94 + (i / 8) * 1.12);
        const [cx, cy] = [Math.cos(a), Math.sin(a)];
        pen.limb(i % 2 ? p.leaf : deep(look, p.leaf, 0.22), [[0.42, -3.35], [0.42 + cx * 0.6, -3.42 + cy * 0.5], [0.42 + cx * 1.16, -3.28 + cy * 0.3 + 0.24]], [0.05, 0.15, 0.02]);
      }
      for (const [x, y] of [[0.32, -3.24], [0.5, -3.2], [0.42, -3.12]]) pen.ball(p.wood, x, y, 0.1);
    },
  },
  { // A meadow with a cow
    back: (s) => {
      s.pen.at(0.3, -0.3, 1.36, (cow) => drawCow(cow, s.look.pale, s.p.dark, near(s.look, 350, 0.74)), 0, false);
      person(s, 0, -0.92, ADULT, upright([[0.1, -0.44], [0.32, -0.66]]), false, (h) => { // A bunch of grass
        for (const dx of [-0.05, 0, 0.05]) h.line(s.p.leaf, 0.035, [0.32, -0.66], [0.38 + dx, -0.84]);
      }, { cap: 'scarf', hat: s.p.red });
    },
    front: ({ pen, p, look }) => {
      pen.form(sprout(p, look), (c) => { // Grass between the bars
        c.moveTo(-SIDE, 0);
        for (let i = 0; i <= 24; i++) c.lineTo(-SIDE + (i / 24) * SIDE * 2, i % 2 ? -0.3 : -0.56 - ((i * 7) % 5) * 0.035);
        c.lineTo(SIDE, 0);
        c.closePath();
      });
      for (const [i, x] of [-1.02, -0.64, -0.2, 0.24, 0.7, 1.06].entries()) bloom(pen, [p.red, look.pale, p.gold][i % 3], i % 3 === 2 ? p.red : p.gold, x, -0.5 - (i % 2) * 0.1, 0.12);
    },
  },
  { // Waters more than their own flowers
    back: (s) => person(s, 0, 0.1, ADULT, upright([[0.34, -0.72], [0.44, -0.74]], { hip: [-0.02, -0.45], neck: [0.06, -0.76], mood: 'smile' }), false, (h) => can(h, s.p.gold, 0.5, -0.76, 0.6)),
    front: (s) => {
      troughs(s.pen, s.p.red, [-0.8, 0]);
      hedge(s.pen, s.p.leaf, -1.1, 0.28, -RAIL - 0.08, 0.15);
      for (const [i, x] of [-1.04, -0.78, -0.52, -0.2, 0.06, 0.3].entries()) bloom(s.pen, i % 2 ? s.p.pink : s.look.pale, s.p.gold, x, -RAIL - 0.2 + (i % 2) * 0.1, 0.12);
    },
    over: ({ pen, look, p, crowd }) => {
      if (crowd < 1) return;
      const water = lerpColor(p.blue, look.pale, 0.5);
      for (const [i, dx] of [0, 0.08, 0.16].entries()) {
        pen.curve(water, 0.045, [[1.12 + dx * 0.4, -1.0], [1.28 + dx, -0.7], [1.34 + dx * 1.2, 0.2], [1.34 + dx * 1.3, 1.05 - i * 0.14]]);
      }
      for (const [x, y] of [[1.24, 1.2], [1.44, 1.14], [1.36, 1.32], [1.58, 1.28], [1.16, 1.04]]) pen.ball(water, x, y, 0.04, 0.06, 0, 0.014);
    },
  },
  { // Gets the water of the one above
    back: (s) => {
      person(s, 0, 0.62, ADULT, upright([[0.16, -0.5], [0.12, -0.92]], { nod: -0.2, mood: 'wow' }));
      if (s.crowd > 0) s.pen.at(0.8, -1.32, 1, (u) => {
        tube(u, s.p.wood, 0.04, [[0, 0.06], [0, -0.42]]);
        u.form(s.p.red, (c) => {
          c.moveTo(-0.64, -0.36);
          c.bezierCurveTo(-0.5, -0.86, 0.5, -0.86, 0.64, -0.36);
          for (let i = 0; i < 4; i++) c.quadraticCurveTo(0.64 - i * 0.32 - 0.16, -0.46, 0.64 - (i + 1) * 0.32, -0.36);
          c.closePath();
        });
        for (const side of [-1, 1]) u.curve(deep(s.look, s.p.red, 0.3), 0.03, [[0, -0.73], [side * 0.22, -0.6], [side * 0.32, -0.36]]);
      }, 0.1);
      person(s, 1, -0.6, CHILD, upright([[-0.2, -0.98], [0.22, -0.98]], { mood: 'sing', arms: [-1, 1] }));
    },
    front: (s) => {
      troughs(s.pen, s.p.blue, [-0.5, 0.36]);
      for (const x of [-0.72, -0.5, -0.28, 0.14, 0.36, 0.58]) {
        s.pen.line(s.p.leaf, 0.05, [x, -RAIL], [x, -RAIL - 0.3]);
        s.pen.blob(x > 0 ? s.p.gold : s.p.red, [[x - 0.1, -RAIL - 0.46], [x - 0.04, -RAIL - 0.38], [x, -RAIL - 0.48], [x + 0.04, -RAIL - 0.38], [x + 0.1, -RAIL - 0.46], [x + 0.08, -RAIL - 0.24], [x - 0.08, -RAIL - 0.24]]);
      }
    },
  },
  { // Plastic flamingos and a deck chair
    back: (s) => {
      const { pen, p, look } = s;
      for (const [x, h, way] of [[0.62, 1.2, 1], [1.02, 1.42, -1]] as const) pen.at(x, 0, 1, (bird) => {
        bird.line(p.metal, 0.04, [0, 0], [0, -h + 0.42]);
        bird.blob(p.pink, [[-0.3, -h + 0.36], [-0.1, -h + 0.18], [0.18, -h + 0.22], [0.2, -h + 0.42], [-0.04, -h + 0.52]]);
        bird.limb(p.pink, [[0.14, -h + 0.32], [0.32, -h + 0.12], [0.16, -h - 0.1], [0.28, -h - 0.26]], [0.06, 0.05, 0.045, 0.06]);
        bird.poly(p.dark, [[0.32, -h - 0.3], [0.48, -h - 0.14], [0.3, -h - 0.2]], 0.014);
        bird.disc(look.ink, 0.29, -h - 0.28, 0.02);
      }, 0, way < 0);
      if (s.crowd > 0) {
        for (const x of [-0.98, -0.16]) pen.line(p.wood, 0.06, [x, 0], [x + 0.5, -0.8]);
        pen.at(-0.72, -0.18, ADULT, (body) => drawPerson(body, { ...s.dress(0), cap: 'straw', hat: p.gold }, { hip: [0.06, -0.24], neck: [-0.12, -0.5], hands: [[0.12, -0.34], [0.16, -0.5]], feet: [[0.5, -0.24], [0.54, -0.2]], legs: [-1, -1], nod: -0.1 }, (h) => {
          h.poly(lerpColor(p.gold, look.pale, 0.3), [[0.1, -0.62], [0.22, -0.62], [0.19, -0.48], [0.13, -0.48]]);
          h.line(p.red, 0.02, [0.16, -0.62], [0.22, -0.74]);
        }));
      }
    },
    front: (s) => {
      for (const x of [-0.9, -0.3, 0.3, 0.9]) s.pen.ball(x > 0 === (Math.abs(x) > 0.5) ? s.p.gold : s.p.red, x, -RAIL + 0.14, 0.1, 0.13);
      s.pen.curve(s.p.dark, 0.025, [[-SIDE, -RAIL], [-0.6, -RAIL + 0.08], [0, -RAIL], [0.6, -RAIL + 0.08], [SIDE, -RAIL]]);
    },
  },
  { // Where is the cat? In the parsley.
    back: (s) => person(s, 0, -0.62, ADULT, upright([[0.2, -0.6], [0.06, -0.94]], { mood: 'wow' }), false, undefined, { style: 2, cap: 'none' }),
    front: ({ pen, p, look }) => {
      pen.box(p.wood, -0.3, -RAIL - 0.02, 1.5, 0.3, 0.03);
      hedge(pen, lerpColor(p.leaf, sprout(p, look), 0.5), -0.26, 1.14, -RAIL - 0.1, 0.18);
      pen.at(0.42, -RAIL - 0.06, 1.1, (cat) => {
        const fur = lerpColor(p.gold, p.red, 0.2);
        cat.poly(fur, [[-0.23, -0.2], [-0.21, -0.5], [-0.06, -0.37], [0.06, -0.37], [0.21, -0.5], [0.23, -0.2]]);
        cat.ball(fur, 0, -0.18, 0.26, 0.22);
        for (const side of [-1, 1]) {
          cat.arc(p.dark, 0.026, side * 0.1, -0.2, 0.05, 0.2, Math.PI - 0.2);
          cat.line(p.dark, 0.014, [side * 0.14, -0.1], [side * 0.34, -0.13]);
        }
        cat.disc(p.red, 0, -0.12, 0.03, 0.022);
      });
      hedge(pen, p.leaf, -0.2, 1.1, -RAIL + 0.06, 0.13);
    },
  },
  { // One man, one cactus
    back: (s) => {
      const { pen, p } = s;
      person(s, 0, -0.36, ADULT, upright([[0.02, -0.4], [0.24, -0.6]], { mood: 'smile' }), false, undefined, { style: 5, cap: 'none', dress: 'trousers' });
      pen.box(p.wood, 0.34, -0.9, 0.62, 0.09, 0.02);
      for (const x of [0.42, 0.88]) pen.line(p.wood, 0.06, [x, -0.84], [x, 0]);
      pot(pen, p.red, 0.65, -0.9, 0.36, 0.3);
      pen.limb(p.leaf, [[0.65, -1.18], [0.65, -1.62]], [0.12, 0.11]);
      pen.limb(p.leaf, [[0.74, -1.34], [0.88, -1.36], [0.9, -1.52]], [0.05, 0.05, 0.045]);
      for (const [x, y] of [[0.6, -1.3], [0.7, -1.42], [0.6, -1.52], [0.66, -1.62], [0.9, -1.46]]) pen.line(s.look.pale, 0.02, [x - 0.03, y - 0.02], [x + 0.03, y + 0.02]);
      bloom(pen, p.pink, p.gold, 0.65, -1.76, 0.11);
    },
    front: () => undefined,
  },
  { // Sunflowers, and who counts the seeds
    back: (s) => {
      const { pen, p } = s;
      person(s, 0, -0.72, CHILD, upright([[0.16, -0.7], [0.24, -0.98]], { nod: -0.3, mood: 'wow' }));
      person(s, 1, 0.94, ADULT, upright([[0.1, -0.44], [0.2, -0.7]]), true);
      for (const [x, h, r] of [[-0.2, 1.72, 0.3], [0.3, 2.1, 0.34], [0.62, 1.44, 0.24]] as const) {
        tube(pen, p.leaf, 0.06, [[x, 0], [x + 0.04, -h * 0.5], [x, -h]], true);
        for (const side of [-1, 1]) pen.limb(p.leaf, [[x, -h * 0.42 - side * 0.1], [x + side * 0.24, -h * 0.5 - side * 0.12]], [0.02, 0.07]);
        pen.poly(p.gold, Array.from({ length: 28 }, (_, i): Dot => [x + Math.cos((i / 28) * TAU) * r * (i % 2 ? 0.7 : 1), -h + Math.sin((i / 28) * TAU) * r * (i % 2 ? 0.7 : 1)]));
        pen.ball(p.wood, x, -h, r * 0.5);
      }
    },
    front: (s) => pot(s.pen, s.p.blue, 0.2, 0, 1.3, 0.42),
  },
  { // Ivy has moved in
    back: (s) => person(s, 0, 0.24, ADULT, upright([[-0.1, -0.5], [0.24, -1.06]], { mood: 'grim' }), false, (h) => { // Shears held up
      for (const side of [-1, 1]) {
        h.line(s.p.metal, 0.04, [0.24, -1.1], [0.24 + side * 0.07, -1.32]);
        h.arc(s.p.red, 0.03, 0.24 + side * 0.05, -1.04, 0.045, 0, TAU);
      }
    }),
    front: ({ pen, p, look }) => {
      hedge(pen, deep(look, p.leaf, 0.12), -1.24, 1.24, -RAIL * 0.4, 0.26);
      hedge(pen, p.leaf, -1.3, -0.2, -RAIL * 0.9, 0.22);
      hedge(pen, p.leaf, -1.36, -0.9, -1.4, 0.2);
      hedge(pen, p.leaf, 0.7, 1.3, -RAIL * 0.95, 0.2);
      for (const [x, long, sway] of [[-1.1, 1.05, 0.1], [-0.6, 0.7, -0.1], [-0.1, 0.95, 0.08], [0.5, 0.6, 0.1], [1.05, 1.1, -0.1]] as const) vine(pen, p.leaf, x, -0.1, long, sway);
    },
  },
  { // Tea under the lemon tree
    back: (s) => {
      const { pen, p } = s;
      person(s, 0, -0.78, ADULT, upright([[0.16, -0.5], [0.24, -0.68]]), false, (h) => h.poly(s.look.pale, [[0.2, -0.76], [0.32, -0.76], [0.3, -0.66], [0.22, -0.66]]));
      person(s, 1, 0.86, ADULT, upright([[0.1, -0.44], [0.24, -0.74]], { mood: 'smile' }), true, (h) => h.poly(s.look.pale, [[0.2, -0.82], [0.32, -0.82], [0.3, -0.72], [0.22, -0.72]]));
      pot(pen, p.gold, 0.04, 0, 0.56, 0.5);
      tube(pen, p.wood, 0.08, [[0.04, -0.46], [0.04, -1.3]]);
      cloud(pen, p.leaf, [[0.04, -1.6, 0.36], [-0.24, -1.44, 0.24], [0.32, -1.46, 0.24], [0.06, -1.88, 0.24]]);
      for (const [x, y] of [[-0.24, -1.4], [0.02, -1.6], [0.28, -1.5], [0.12, -1.86], [-0.12, -1.76], [0.1, -1.36]]) pen.ball(p.gold, x, y, 0.08, 0.065, 0.4);
    },
    front: () => undefined,
  },
  { // Keeps bees
    back: (s) => {
      const { pen, p, look } = s;
      person(s, 0, -0.5, ADULT, upright([[0.12, -0.5], [0.3, -0.62]]), false, (h) => h.poly(p.gold, [[0.26, -0.72], [0.4, -0.72], [0.4, -0.54], [0.26, -0.54]]), { cap: 'straw', hat: look.pale, top: look.pale, striped: false });
      for (const [i, w] of [0.36, 0.42, 0.38, 0.26].entries()) pen.box(i % 2 ? p.gold : lerpColor(p.gold, p.wood, 0.3), 0.62 - w, -0.86 - i * 0.2, w * 2, 0.22, 0.11);
      pen.disc(p.dark, 0.62, -0.92, 0.09, 0.08);
      for (const x of [0.36, 0.88]) pen.line(p.wood, 0.07, [x, -0.64], [x, 0]);
      for (const [x, y] of [[0.1, -1.5], [0.34, -1.8], [1.1, -1.44], [0.98, -1.86], [-0.06, -1.86]]) {
        pen.disc(withAlpha(look.pale, 0.9), x - 0.02, y - 0.055, 0.05, 0.04);
        pen.ball(p.gold, x, y, 0.06, 0.042, 0, 0.02);
        pen.line(p.dark, 0.022, [x, y - 0.035], [x, y + 0.035]);
      }
    },
    front: (s) => {
      troughs(s.pen, s.p.wood, [-0.7, 0.7]);
      for (const [i, x] of [-1, -0.82, -0.64, -0.46, 0.42, 0.6, 0.78, 0.96].entries()) s.pen.limb(i % 2 ? s.p.plum : lerpColor(s.p.plum, s.look.pale, 0.3), [[x, -RAIL], [x + 0.02, -RAIL - 0.36]], [0.03, 0.05], 0.018);
    },
  },
  { // The first prize: a pumpkin on a rope
    back: (s) => {
      person(s, 0, -0.2, ADULT, upright([[0.3, -0.62], [0.34, -0.72]], { hip: [-0.08, -0.43], neck: [-0.16, -0.74], feet: [[-0.02, 0], [0.16, 0]], mood: 'blow' }));
      person(s, 1, -0.86, CHILD, upright([[0.3, -0.6], [0.36, -0.7]], { hip: [-0.08, -0.43], neck: [-0.16, -0.74], mood: 'blow' }));
    },
    front: ({ pen, p }) => {
      hedge(pen, p.leaf, -1.2, 0.1, -0.16, 0.16);
      for (const x of [-0.9, -0.3]) pen.ball(p.gold, x, -0.22, 0.2, 0.16);
    },
    over: ({ pen, p, look }) => {
      pen.curve(p.wood, 0.05, [[0.24, -1.05], [0.6, -1.02], [0.86, -0.92], [0.86, 0.1]]);
      const fruit = lerpColor(p.gold, p.red, 0.35);
      for (const [dx, r] of [[-0.36, 0.3], [0.36, 0.3], [-0.18, 0.34], [0.18, 0.34], [0, 0.32]] as const) pen.ball(fruit, 0.86 + dx, 0.52, r, 0.44);
      pen.limb(p.leaf, [[0.86, 0.12], [0.84, -0.04]], [0.07, 0.05]);
      pen.disc(light(look, fruit, 0.5), 0.56, 0.3, 0.05, 0.13, 0.3);
      pen.curve(p.wood, 0.05, [[0.52, 0.86], [0.86, 0.98], [1.2, 0.86]]);
    },
  },
  { // Roses for someone across the street
    back: (s) => {
      person(s, 0, 0.1, ADULT, upright([[0.26, -0.56], [0.1, -0.5]], { mood: 'sing' }), false, (h) => h.at(0.12, -0.5, 1, (g) => {
        tube(g, s.p.wood, 0.03, [[0, 0], [0.34, -0.14]]);
        cloud(g, s.p.gold, [[-0.1, 0.05, 0.12], [0.04, 0, 0.09]], 0.02);
        g.disc(s.p.dark, -0.04, 0.02, 0.035);
      }));
      const { pen, p } = s;
      pen.curve(p.leaf, 0.05, [[-1.1, 0], [-1.16, -1], [-0.9, -1.7], [-0.2, -2.02], [0.6, -1.9], [1.04, -1.5]]);
      for (const [x, y] of [[-1.16, -1.1], [-1.0, -1.5], [-0.7, -1.84], [-0.3, -1.98], [0.14, -2.0], [0.6, -1.88], [0.94, -1.6]]) {
        pen.ball(p.leaf, x + 0.1, y + 0.08, 0.11, 0.07, 0.5, 0.018);
        pen.ball(p.red, x, y, 0.12);
        pen.arc(light(s.look, p.red, 0.4), 0.026, x, y, 0.055, 0, 4.4);
      }
    },
    front: (s) => {
      troughs(s.pen, s.look.pale, [-0.74, 0.74]);
      for (const x of [-0.94, -0.54, 0.54, 0.94]) for (const [dx, long] of [[0, 0.62], [0.13, 0.4]]) vine(s.pen, s.p.leaf, x + dx, -RAIL + 0.1, long + s.lush * 0.3, 0.06, s.p.red);
    },
  },
  { // Lettuce, and the one who eats it
    back: (s) => {
      person(s, 0, 0.62, CHILD, upright([[0.18, -0.62], [0.22, -0.5]]), true);
      person(s, 1, -0.72, ADULT, upright([[0.12, -0.44], [0.24, -0.56]]), false, (h) => can(h, s.p.red, 0.32, -0.56, 0.2));
      s.pen.at(0.02, -0.52, 1, (r) => { // Rabbit
        const fur = light(s.look, s.p.wood, 0.62);
        for (const dx of [-0.07, 0.07]) r.limb(fur, [[dx, -0.5], [dx * 1.8, -0.86]], [0.055, 0.05]);
        r.ball(fur, 0, -0.14, 0.24, 0.28);
        r.ball(fur, 0, -0.46, 0.17, 0.15);
        for (const side of [-1, 1]) r.disc(s.p.dark, side * 0.07, -0.48, 0.022, 0.03);
        r.disc(s.p.red, 0, -0.42, 0.025, 0.018);
        r.blob(sprout(s.p, s.look), [[-0.1, -0.36], [0.1, -0.36], [0.16, -0.22], [0, -0.16], [-0.16, -0.22]]);
      });
      s.pen.box(s.p.wood, -0.4, -0.56, 0.84, 0.56, 0.03);
    },
    front: (s) => {
      troughs(s.pen, s.p.leaf, [-0.72, 0.72]);
      for (const x of [-0.94, -0.72, -0.5, 0.5, 0.72, 0.94]) {
        cloud(s.pen, sprout(s.p, s.look), [[x, -RAIL - 0.12, 0.12], [x - 0.08, -RAIL - 0.04, 0.09], [x + 0.08, -RAIL - 0.04, 0.09]], 0.02);
        s.pen.disc(light(s.look, sprout(s.p, s.look), 0.4), x, -RAIL - 0.1, 0.06);
      }
    },
  },
  { // Socks between the geraniums
    back: (s) => {
      const { pen, p, look } = s;
      person(s, 0, -0.1, ADULT, upright([[0.24, -0.98], [0.34, -0.96]], { nod: -0.2 }));
      person(s, 1, -0.86, CHILD, upright([[-0.2, -0.5], [0.2, -0.86]], { mood: 'sing' }));
      pen.curve(p.dark, 0.025, [[-1.2, -1.6], [0, -1.46], [1.2, -1.62]]);
      for (const [i, x] of [-0.94, -0.6, 0.5, 0.76, 1.02].entries()) pen.at(x, -1.52 - Math.abs(x) * 0.06, 1, (sock) => {
        const color = [p.red, p.blue, p.gold, look.pale, p.leaf][i];
        sock.blob(color, [[-0.07, 0], [0.07, 0], [0.07, 0.24], [0.2, 0.32], [0.17, 0.42], [-0.02, 0.4], [-0.08, 0.26]]);
        sock.line(deep(look, color, 0.3), 0.03, [-0.06, 0.07], [0.06, 0.07]);
      });
    },
    front: (s) => {
      troughs(s.pen, s.p.gold, [-0.78, 0, 0.78]);
      hedge(s.pen, s.p.leaf, -1.1, 1.1, -RAIL - 0.08, 0.14);
      for (let i = 0; i < 9; i++) cloud(s.pen, i % 3 === 1 ? s.p.pink : s.p.red, [[-1.08 + i * 0.27, -RAIL - 0.24 - (i % 2) * 0.08, 0.07], [-1.0 + i * 0.27, -RAIL - 0.2 - (i % 2) * 0.08, 0.06], [-1.05 + i * 0.27, -RAIL - 0.32 - (i % 2) * 0.08, 0.055]], 0.02);
    },
  },
];

// scheme-mode: semantic
export const windowBoxBalconies: PatternGenerator = {
  name: 'window-box-balconies',
  displayName: 'Window Box Balconies',
  description: 'Sunny house fronts where every balcony grows something: tomatoes, a palm that is too tall, a meadow with a cow, plastic flamingos, neighbours who water each other, a cat in the parsley and a man with only one cactus.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const balconySize = getParam(options, paramDefs, 'balconySize');
    const planting = getParam(options, paramDefs, 'planting');
    const neighbours = getParam(options, paramDefs, 'neighbours');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const p = paintsOf(look);
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.122, 21) * balconySize;
    const [slideX, slideY, firstGarden, firstRail, firstHue, stepRoll, sun] = rolls(forkRand(rand), 7);
    const cellAt = forkPlaces(rand);
    const peopleAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.034);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [across, down] = [3.3, 3.12];
    const [offX, offY] = [(slideX - 0.5) * across, (slideY - 0.5) * 1.6 + 1.1];
    const count = GARDENS.length;
    const stride = pick([5, 7, 11], stepRoll);
    const colors = look.brights;
    const shade = withAlpha(ink, night ? 0.42 : 0.22);
    // The sun stands high on the left or on the right
    const slant = sun < 0.5 ? 1 : -1;
    const iron = night ? lerpColor(ink, pale, 0.72) : lerpColor(ink, p.leaf, single ? 0 : 0.12);

    /** Two columns share a house */
    const houseOf = (col: number) => Math.floor(col / 2);
    const wallOf = (house: number) => {
      const hue = colors[wrap(house + Math.floor(firstHue * 7), colors.length)];
      return night ? toned(look, lerpColor(bg, hue, 0.55), 0.3) : toned(look, lerpColor(hue, pale, 0.42), single ? 0.82 : 0.78);
    };
    const columnLift = (col: number) => {
      const [lift] = rolls(cellAt(houseOf(col), 0, 1), 1);
      return (lift - 0.5) * 1.5 + (wrap(col, 2) ? 0.28 : 0);
    };
    const gardenOf = (col: number, row: number) => {
      const plain = wrap(Math.floor(firstGarden * count) + col * stride + row * 3, count);
      const above = wrap(Math.floor(firstGarden * count) + col * stride + (row - 1) * 3, count);
      return above === LEAKS ? WET : plain === WET ? WET + 1 : plain;
    };

    const cols = [Math.floor((-halfX - offX) / across) - 1, Math.ceil((halfX - offX) / across) + 1];
    // Walls first
    for (let col = cols[0]; col <= cols[1]; col++) {
      const x = offX + (col - 0.5) * across;
      const wall = wallOf(houseOf(col));
      pen.flat(wall, x - 0.01, -halfY - 1, across + 0.02, halfY * 2 + 2);
      const [style] = rolls(cellAt(houseOf(col), 0, 2), 1);
      const lift = columnLift(col - wrap(col, 2));
      for (let row = Math.floor((-halfY - offY - lift) / down) - 1; row * down + offY + lift < halfY + down; row++) {
        const y = row * down + offY + lift;
        if (style < 0.34 && unit > 26) { // Courses of brick in a few places
          for (let i = 0; i < 7; i++) {
            const [bx, by, long] = rolls(cellAt(col, row, 3, i), 3);
            pen.box(deep(look, wall, 0.12), x + bx * (across - 0.5), y - Math.floor(by * 14) * 0.2, 0.32 + long * 0.14, 0.15, 0.02, 0);
          }
        } else if (style < 0.67) for (let j = 0; j < 6; j++) pen.line(deep(look, wall, 0.1), 0.028, [x, y - j * down / 6], [x + across, y - j * down / 6]);
        pen.flat(light(look, wall, 0.44), x, y + 0.72, across, 0.17);
        pen.flat(deep(look, wall, 0.2), x, y + 0.89, across, 0.05);
      }
    }
    // Pipes between the houses
    for (let col = cols[0]; col <= cols[1]; col++) if (wrap(col, 2) === 0) {
      const x = offX + (col - 0.5) * across;
      pen.flat(shade, x + (slant > 0 ? 0.08 : -0.24), -halfY - 1, 0.16, halfY * 2 + 2);
      pen.box(deep(look, p.metal, 0.1), x - 0.09, -halfY - 1, 0.18, halfY * 2 + 2, 0);
      for (let k = -8; k < 8; k++) if (Math.abs(k * 1.7) < halfY + 1) pen.box(p.metal, x - 0.13, k * 1.7, 0.26, 0.12, 0.02);
    }

    const rows = [Math.floor((-halfY - offY) / down) - 1, Math.ceil((halfY - offY) / down) + 2];
    let late: (() => void)[] = [];
    for (let row = rows[0]; row <= rows[1]; row++) {
      const now = late;
      late = [];
      for (let col = cols[0]; col <= cols[1]; col++) {
        const house = houseOf(col);
        const wall = wallOf(house);
        const [railRoll, doorRoll, awningRoll, shutterRoll, vineRoll, crowdRoll, gardenRoll, jitter] = rolls(cellAt(col, row, 4), 8);
        const x = offX + col * across + (jitter - 0.5) * 0.16;
        const y = row * down + offY + columnLift(col);
        const wears = [0, 1].map((k) => outfitOf(look, peopleAt(col, row, k), wall, ['none', 'none', 'none', 'cap', 'scarf', 'band', 'beret', 'turban']));
        if (y < -halfY - 1.6 || y > halfY + 4.4) continue;
        const garden = GARDENS[gardenOf(col, row)];
        const crowd = crowdRoll < neighbours * 1.1 ? (crowdRoll < neighbours * 0.95 ? 2 : 1) : 0;
        const accent = toned(look, colors[wrap(house * 2 + 3 + Math.floor(firstHue * 7), colors.length)], night ? 0.46 : single ? 0.36 : 0.44);
        pen.at(x, y, 1, (place) => {
          const { look: own } = place;
          const frame = light(own, wall, 0.62);
          const stage: Stage = { pen: place, p, look, dress: (k) => wears[k], crowd, lush: planting, roll: gardenRoll };
          // Door, shutters, awning
          place.box(frame, -0.74, -2.16, 1.48, 2.16, [0.05, 0.05, 0, 0]);
          const lit = doorRoll < 0.4;
          place.flat(lit ? toned(look, p.gold, night ? 0.6 : 0.56) : toned(look, p.blue, night ? 0.2 : 0.28), -0.64, -2.06, 1.28, 2.06);
          if (doorRoll < 0.7) for (const side of [-1, 1]) place.form(lerpColor(pale, accent, 0.18), (c) => { // Curtains
            c.moveTo(side * 0.64, -2.06);
            c.lineTo(side * 0.1, -2.06);
            c.quadraticCurveTo(side * 0.24, -1, side * 0.56, -0.7);
            c.lineTo(side * 0.64, 0);
            c.closePath();
          }, 0);
          else {
            place.line(frame, 0.06, [0, -2.06], [0, 0]);
            for (const dx of [-0.4, 0.22]) place.facet(withAlpha(pale, 0.2), [dx, -2.06], [dx + 0.2, -2.06], [dx - 0.16, 0], [dx - 0.36, 0]);
          }
          if (shutterRoll < 0.7) for (const side of [-1, 1]) {
            place.flat(shade, side * 1.0 - 0.24 + slant * 0.1, -2.06, 0.48, 2.06);
            place.box(accent, side * 1.0 - 0.24, -2.12, 0.48, 2.12, 0.02);
            if (unit > 30) for (let k = 0; k < 11; k++) place.line(deep(look, accent, 0.28), 0.03, [side * 1.0 - 0.16, -1.98 + k * 0.18], [side * 1.0 + 0.16, -1.98 + k * 0.18]);
          }
          if (awningRoll < 0.46 && garden !== GARDENS[PALM]) {
            const [cloth, second] = awningRoll < 0.23 ? [accent, pale] : [toned(look, colors[wrap(house + row + 1, colors.length)], night ? 0.56 : 0.5), lerpColor(pale, wall, 0.2)];
            place.facet(shade, [-1.05, -2.0], [1.05, -2.0], [1.2 + slant * 0.44, -1.18], [-1.2 + slant * 0.44, -1.18]);
            for (let i = 0; i < 8; i++) {
              const [a, b, c0, d] = [-1 + i * 0.25, -0.75 + i * 0.25, -1.3 + i * 0.325, -0.975 + i * 0.325];
              place.form(i % 2 ? second : cloth, (c) => {
                c.moveTo(a, -2.4);
                c.lineTo(b, -2.4);
                c.lineTo(d, -1.86);
                c.quadraticCurveTo((c0 + d) / 2, -1.62, c0, -1.86);
                c.closePath();
              }, 0.026);
            }
          }
          // Shadow of the floor and the railing
          place.facet(shade, [-1.4, 0.1], [1.4, 0.1], [1.4 + slant * 0.62, 0.98], [-1.4 + slant * 0.62, 0.98]);
          // Floor on brackets
          for (const side of [-1, 1]) place.form(light(own, wall, 0.3), (c) => {
            c.moveTo(side * 1.12, 0.1);
            c.lineTo(side * 1.12, 0.52);
            c.quadraticCurveTo(side * 0.96, 0.24, side * 0.72, 0.1);
            c.closePath();
          });
          garden.back(stage);
          place.box(light(own, wall, 0.5), -1.42, -0.02, 2.84, 0.19, 0.03);
          place.flat(deep(own, wall, 0.12), -1.4, 0.11, 2.8, 0.05);
          const kind = wrap(Math.floor(firstRail * RAILINGS.length) + house * 3 + row + (railRoll < 0.3 ? 4 : 0), RAILINGS.length);
          const draw = RAILINGS[kind];
          const paint = wrap(house + row, 3) === 1 ? accent : iron;
          hoopRail(place, paint, draw);
          garden.front(stage);
          // What grows over the edge
          const greens = garden === GARDENS[CACTUS] ? 0 : Math.round(planting * 5 * (0.4 + vineRoll));
          for (let k = 0; k < greens; k++) {
            const [at, long, sway, flower] = rolls(peopleAt(col, row, 5, k), 4);
            vine(place, k % 2 ? p.leaf : sprout(p, look), -1.2 + ((k + at * 0.8) / greens) * 2.4, -0.04, 0.4 + long * 0.75 * planting, (sway - 0.5) * 0.24, flower < 0.45 ? pick([p.red, pale, p.gold, p.pink], flower / 0.45) : undefined);
          }
          if (garden.over) late.push(() => pen.at(x, y, 1, (again) => garden.over?.({ ...stage, pen: again })));
        });
      }
      for (const draw of now) draw();
    }
    for (const draw of late) draw();
    ctx.restore();
  },
};

function hoopRail(pen: Pen, color: string, draw: Railing) {
  const { look, pixel, rim } = pen;
  const w = Math.max(0.042, 0.9 / pixel);
  if (pixel > 34) pen.stroke(deep(look, color, 0.72), w + rim * 0.9, draw);
  pen.stroke(color, w, draw);
  pen.box(color, -SIDE - 0.06, -RAIL - 0.05, SIDE * 2 + 0.12, 0.09, 0.04);
  for (const side of [-1, 1]) {
    pen.box(color, side * SIDE - 0.045, -RAIL - 0.04, 0.09, RAIL + 0.06, 0.02);
    pen.ball(color, side * SIDE, -RAIL - 0.12, 0.08);
  }
}
