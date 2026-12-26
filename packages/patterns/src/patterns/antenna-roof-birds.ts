import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'aerialSize', label: 'Aerial Size', min: 0.8, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'wiring', label: 'Wiring', min: 0.2, max: 1, step: 0.05, defaultValue: 0.75 },
  { type: 'slider', key: 'birds', label: 'Birds', min: 0.3, max: 1, step: 0.05, defaultValue: 0.85 },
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

// ── Birds, about one unit long, feet at y = 0, turned to the right ─────────

type BirdKind = 'sparrow' | 'pigeon' | 'crow' | 'stork' | 'magpie' | 'owl' | 'gull' | 'tit' | 'hoopoe';

function birdOf(pen: Pen, kind: BirdKind, p: Paints, mood: 'calm' | 'sing' | 'sleep' = 'calm') {
  const { look } = pen;
  const { ink, pale } = look;
  const brown = lerpColor(p.wood, pale, 0.16);
  const grey = lerpColor(ink, pale, 0.56);
  const black = lerpColor(ink, look.single ? pale : p.blue, 0.2);
  const eye = (x: number, y: number, r = 0.035, dark = false) => {
    if (mood === 'sleep') return pen.arc(dark ? pale : ink, 0.026, x, y - 0.01, r * 1.2, 0.2, Math.PI - 0.2);
    if (dark) pen.disc(p.gold, x, y, r * 1.5);
    pen.disc(ink, x, y, r);
    if (pen.pixel > 34) pen.disc(pale, x + r * 0.35, y - r * 0.4, r * 0.34);
  };
  const legs = (color: string, high: number, ...xs: number[]) => {
    for (const x of xs) {
      pen.line(color, 0.035, [x, -high], [x, -0.01]);
      pen.line(color, 0.035, [x - 0.05, 0], [x + 0.08, 0]);
    }
  };
  /** Closed, or open while it sings */
  const beak = (color: string, x: number, y: number, long: number, thick: number) => {
    if (mood === 'sing') {
      pen.poly(color, [[x, y - thick], [x + long, y - thick * 1.5], [x, y + thick * 0.1]], 0.014);
      pen.poly(color, [[x, y], [x + long * 0.8, y + thick * 1.7], [x, y + thick]], 0.014);
    } else pen.poly(color, [[x, y - thick], [x + long, y + thick * 0.15], [x, y + thick]], 0.014);
  };
  if (kind === 'sparrow' || kind === 'tit') {
    const small = kind === 'tit';
    const [back, breast, cap] = small ? [p.blue, p.gold, p.blue] : [brown, light(look, brown, 0.66), lerpColor(p.red, ink, 0.24)];
    pen.poly(deep(look, back, 0.16), [[-0.26, -0.36], [-0.66, -0.36], [-0.68, -0.22], [-0.24, -0.2]]);
    legs(p.wood, 0.14, -0.02, 0.12);
    const body: readonly Dot[] = [[-0.38, -0.3], [-0.24, -0.56], [0, -0.7], [0.16, -0.86], [0.38, -0.8], [0.44, -0.58], [0.38, -0.32], [0.14, -0.12], [-0.16, -0.13]];
    pen.blob(breast, body);
    pen.clip((c) => traceSmooth(c, body), () => {
      pen.blob(cap, [[-0.02, -0.72], [0.14, -0.96], [0.5, -0.9], [0.5, -0.74], [0.24, -0.72], [0.08, -0.6]], 0);
      if (small) {
        pen.line(ink, 0.05, [0.12, -0.63], [0.5, -0.63]);
        pen.line(ink, 0.05, [0.1, -0.12], [0.3, -0.5]);
      } else pen.disc(ink, 0.42, -0.5, 0.1, 0.13);
    });
    beak(small ? ink : p.dark, 0.41, -0.66, 0.15, 0.055);
    eye(0.29, -0.67);
    pen.blob(back, [[-0.44, -0.28], [-0.2, -0.56], [0.08, -0.56], [0.14, -0.38], [-0.06, -0.24]]);
    pen.line(light(look, back, 0.7), 0.035, [-0.14, -0.5], [-0.02, -0.28]);
  } else if (kind === 'pigeon') {
    pen.poly(deep(look, grey, 0.3), [[-0.3, -0.4], [-0.78, -0.3], [-0.78, -0.18], [-0.3, -0.2]]);
    legs(p.red, 0.16, -0.02, 0.12);
    pen.blob(grey, [[-0.42, -0.34], [-0.2, -0.52], [0.06, -0.62], [0.14, -0.86], [0.27, -0.95], [0.4, -0.86], [0.38, -0.68], [0.46, -0.46], [0.34, -0.22], [0.1, -0.13], [-0.18, -0.16]]);
    pen.blob(p.leaf, [[0.13, -0.72], [0.38, -0.7], [0.44, -0.54], [0.06, -0.6]], 0);
    pen.blob(p.plum, [[0.08, -0.58], [0.43, -0.54], [0.45, -0.44], [0.08, -0.48]], 0);
    beak(p.gold, 0.38, -0.83, 0.15, 0.04);
    pen.disc(pale, 0.39, -0.87, 0.04, 0.03);
    eye(0.29, -0.85, 0.034, true);
    pen.blob(light(look, grey, 0.36), [[-0.54, -0.28], [-0.26, -0.52], [0.06, -0.52], [0.14, -0.36], [-0.08, -0.24]]);
    for (const x of [-0.3, -0.18]) pen.line(ink, 0.045, [x, -0.44], [x + 0.07, -0.27]);
  } else if (kind === 'crow') {
    pen.poly(black, [[-0.32, -0.44], [-0.9, -0.28], [-0.88, -0.14], [-0.3, -0.24]]);
    legs(p.metal, 0.2, -0.02, 0.14);
    pen.blob(black, [[-0.46, -0.34], [-0.2, -0.58], [0.08, -0.7], [0.18, -0.92], [0.38, -0.96], [0.5, -0.82], [0.46, -0.62], [0.42, -0.4], [0.24, -0.2], [-0.12, -0.18]]);
    beak(p.metal, 0.46, -0.78, 0.3, 0.08);
    eye(0.36, -0.82, 0.032, true);
    pen.blob(light(look, black, 0.14), [[-0.72, -0.24], [-0.3, -0.54], [0.06, -0.58], [0.16, -0.4], [-0.1, -0.26]]);
    for (const k of [0, 1, 2]) pen.line(light(look, black, 0.34), 0.026, [-0.46 + k * 0.14, -0.38 - k * 0.04], [-0.22 + k * 0.12, -0.33 - k * 0.02]);
  } else if (kind === 'magpie') {
    pen.limb(p.leaf, [[-0.28, -0.4], [-0.72, -0.24], [-1.16, -0.06]], [0.09, 0.085, 0.05]);
    legs(ink, 0.18, -0.02, 0.12);
    pen.blob(pale, [[-0.4, -0.34], [-0.2, -0.52], [0.08, -0.6], [0.3, -0.56], [0.36, -0.36], [0.2, -0.17], [-0.12, -0.17]]);
    pen.blob(black, [[-0.04, -0.62], [0.14, -0.86], [0.34, -0.88], [0.46, -0.74], [0.4, -0.5], [0.26, -0.4], [0.08, -0.5]]);
    beak(ink, 0.43, -0.72, 0.21, 0.055);
    eye(0.32, -0.75, 0.032, true);
    pen.blob(p.blue, [[-0.6, -0.3], [-0.26, -0.5], [0, -0.5], [0.06, -0.36], [-0.14, -0.26]]);
    pen.blob(pale, [[-0.12, -0.5], [0.04, -0.54], [0.12, -0.42], [0, -0.38]], 0.014);
  } else if (kind === 'gull') {
    pen.poly(ink, [[-0.4, -0.38], [-0.88, -0.36], [-0.4, -0.22]]);
    legs(p.gold, 0.18, -0.02, 0.12);
    pen.blob(pale, [[-0.46, -0.34], [-0.2, -0.46], [0.08, -0.56], [0.16, -0.82], [0.34, -0.9], [0.48, -0.78], [0.42, -0.6], [0.42, -0.38], [0.22, -0.17], [-0.14, -0.17]]);
    beak(p.gold, 0.45, -0.73, 0.26, 0.055);
    pen.disc(p.red, 0.58, -0.7, 0.026);
    eye(0.34, -0.76);
    pen.blob(lerpColor(grey, pale, 0.3), [[-0.66, -0.3], [-0.26, -0.5], [0.06, -0.5], [0.16, -0.36], [-0.08, -0.24]]);
  } else if (kind === 'owl') {
    legs(p.gold, 0.1, -0.12, 0.12);
    pen.poly(brown, [[-0.3, -0.86], [-0.34, -1.12], [-0.08, -1], [0.08, -1], [0.34, -1.12], [0.3, -0.86]]);
    pen.blob(brown, [[0, -1.02], [0.34, -0.9], [0.4, -0.5], [0.28, -0.12], [0, -0.05], [-0.28, -0.12], [-0.4, -0.5], [-0.34, -0.9]]);
    pen.blob(light(look, brown, 0.6), [[0, -0.6], [0.22, -0.5], [0.2, -0.18], [0, -0.09], [-0.2, -0.18], [-0.22, -0.5]], 0);
    for (const [x, y] of [[-0.1, -0.42], [0.1, -0.42], [0, -0.31], [-0.09, -0.2], [0.09, -0.2]] as const) pen.arc(brown, 0.034, x, y, 0.05, 0.2, Math.PI - 0.2);
    for (const side of [-1, 1]) {
      pen.disc(light(look, brown, 0.6), side * 0.16, -0.78, 0.17);
      if (mood === 'sleep') pen.arc(ink, 0.034, side * 0.15, -0.8, 0.08, 0.2, Math.PI - 0.2);
      else {
        pen.ball(p.gold, side * 0.15, -0.78, 0.1, 0.1, 0, 0.018);
        pen.disc(ink, side * 0.14, -0.78, 0.05);
      }
      pen.blob(deep(look, brown, 0.24), [[side * 0.36, -0.7], [side * 0.45, -0.4], [side * 0.3, -0.14], [side * 0.27, -0.42]]);
    }
    pen.poly(p.gold, [[-0.05, -0.72], [0.05, -0.72], [0, -0.6]], 0.014);
  } else if (kind === 'hoopoe') {
    const sand = lerpColor(p.gold, p.pink, 0.55);
    pen.poly(ink, [[-0.3, -0.38], [-0.76, -0.28], [-0.74, -0.16], [-0.28, -0.22]]);
    legs(ink, 0.15, 0, 0.12);
    for (const [k, a] of [-2.7, -2.35, -2, -1.65].entries()) pen.limb(sand, [[0.24, -0.8], [0.24 + Math.cos(a) * 0.36, -0.8 + Math.sin(a) * (0.32 + (k % 2) * 0.05)]], [0.04, 0.04]);
    for (const a of [-2.7, -2.35, -2, -1.65]) pen.disc(ink, 0.24 + Math.cos(a) * 0.37, -0.8 + Math.sin(a) * 0.36, 0.04);
    pen.blob(sand, [[-0.38, -0.32], [-0.16, -0.5], [0.08, -0.6], [0.16, -0.82], [0.32, -0.87], [0.42, -0.75], [0.38, -0.5], [0.32, -0.28], [0.1, -0.14], [-0.16, -0.16]]);
    beak(ink, 0.4, -0.74, 0.34, 0.035);
    eye(0.31, -0.75);
    pen.blob(ink, [[-0.5, -0.28], [-0.22, -0.48], [0.06, -0.48], [0.12, -0.34], [-0.08, -0.22]]);
    for (const x of [-0.26, -0.12, 0]) pen.line(pale, 0.04, [x, -0.46], [x + 0.03, -0.25]);
  } else {
    // A stork on long legs
    pen.line(p.red, 0.045, [0.02, -0.86], [0, -0.42], [0.04, 0]);
    pen.line(p.red, 0.045, [0.12, -0.86], [0.34, -0.54], [0.12, -0.44]);
    for (const x of [0.04]) pen.line(p.red, 0.04, [x - 0.06, 0], [x + 0.1, 0]);
    pen.poly(ink, [[-0.3, -1.06], [-0.72, -0.94], [-0.66, -0.82], [-0.24, -0.86]]);
    pen.blob(pale, [[-0.42, -0.98], [-0.14, -1.14], [0.1, -1.18], [0.18, -1.42], [0.24, -1.62], [0.4, -1.64], [0.46, -1.52], [0.36, -1.4], [0.34, -1.12], [0.2, -0.88], [-0.12, -0.84]]);
    beak(p.red, 0.43, -1.54, 0.56, 0.05);
    eye(0.36, -1.55, 0.03);
    pen.blob(ink, [[-0.6, -0.92], [-0.26, -1.08], [0, -1.08], [0.06, -0.98], [-0.18, -0.88]]);
    pen.blob(pale, [[-0.24, -1.1], [0.04, -1.14], [0.14, -1.02], [-0.06, -0.96]], 0.014);
  }
}

/** A bird in the air, one unit from beak to tail. `lift` from -1 (wings down) to 1 (wings up) */
function flyingBird(pen: Pen, body: string, wing: string, tip: string, beak: string, lift: number) {
  const { look } = pen;
  const top = -0.18 - 0.62 * lift;
  const far = deep(look, wing, 0.24);
  pen.blob(far, [[-0.1, -0.06], [0.02, top * 0.7], [0.3, top * 1.1], [0.24, top * 0.5], [0.24, -0.02]]);
  pen.poly(tip, [[-0.36, -0.06], [-0.72, -0.14], [-0.76, 0.02], [-0.36, 0.08]]);
  pen.blob(body, [[-0.46, 0], [-0.1, -0.13], [0.24, -0.13], [0.4, -0.14], [0.5, -0.02], [0.34, 0.1], [-0.06, 0.13]]);
  pen.poly(beak, [[0.47, -0.08], [0.68, -0.01], [0.47, 0.03]], 0.014);
  pen.disc(look.ink, 0.38, -0.05, 0.03);
  const near0: readonly Dot[] = [[-0.2, -0.04], [-0.28, top * 0.7], [-0.46, top * 1.2], [-0.1, top], [0.14, top * 0.45], [0.2, -0.02]];
  pen.blob(wing, near0);
  pen.clip((c) => traceSmooth(c, near0), () => pen.disc(tip, -0.46, top * 1.2, 0.24, 0.24));
}

// ── Aerials, with the foot of the mast at 0, 0. Each returns places where a bird can sit. ─────────

type Aerial = (pen: Pen, main: string, trim: string, p: Paints) => Dot[];

const mast = (pen: Pen, color: string, high: number) => tube(pen, color, 0.075, [[0, 0.1], [0, -high]]);

const knob = (pen: Pen, color: string, x: number, y: number, r = 0.07) => pen.ball(color, x, y, r);

const hoop = (pen: Pen, color: string, width: number, trace: (c: Ctx) => void) => {
  const { look, pixel, rim } = pen;
  pen.stroke(deep(look, color, 0.72), Math.max(width, 1.1 / pixel) + Math.max(rim, 1.2 / pixel), trace);
  pen.stroke(color, Math.max(width, 1.1 / pixel), trace);
};

/** Index of the dish, which a crow turns */
const DISH = 2;

const AERIALS: readonly Aerial[] = [
  (pen, main, trim, p) => { // Fishbone
    mast(pen, p.metal, 2.1);
    const bars = [0.78, 0.66, 0.54, 0.42, 0.3];
    bars.forEach((w, i) => {
      tube(pen, i === 1 ? trim : main, 0.07, [[-w, -0.98 - i * 0.26], [w, -0.98 - i * 0.26]]);
      for (const side of [-1, 1]) knob(pen, trim, side * w, -0.98 - i * 0.26, 0.055);
    });
    return [[0.45, -1.02], [-0.4, -1.54], [0, -2.12]];
  },
  (pen, main, trim, p) => { // Boom with rods that get shorter
    mast(pen, p.metal, 1.62);
    tube(pen, main, 0.085, [[-0.92, -1.5], [0.92, -1.7]]);
    [0.5, 0.44, 0.38, 0.32, 0.26, 0.2].forEach((h, i) => {
      const x = -0.84 + i * 0.33;
      const y = -1.6 + x * -0.11;
      tube(pen, i === 1 ? trim : main, 0.06, [[x, y - h], [x, y + h]]);
      if (i === 1) for (const side of [-1, 1]) knob(pen, trim, x, y + side * h, 0.05);
    });
    return [[0.3, -1.68], [-0.67, -1.58], [0.66, -1.7]];
  },
  (pen, main, trim, p) => { // Dish
    mast(pen, p.metal, 0.95);
    tube(pen, p.metal, 0.06, [[0, -0.6], [0.42, -0.78]]);
    pen.at(0.02, -1.3, 1, (dish) => {
      dish.ball(deep(pen.look, main, 0.24), 0.07, 0, 0.44, 0.72);
      dish.ball(main, 0, 0, 0.44, 0.72);
      dish.disc(light(pen.look, main, 0.3), -0.02, -0.02, 0.34, 0.6);
      dish.disc(light(pen.look, main, 0.55), -0.05, -0.05, 0.21, 0.42);
      for (const y of [-0.62, 0.62]) dish.line(p.metal, 0.04, [-0.05, y], [-0.72, 0]);
      dish.line(p.metal, 0.04, [0.02, 0], [-0.72, 0]);
      dish.ball(trim, -0.76, 0, 0.1, 0.13);
    }, 0.36);
    return [[0.36, -1.92]];
  },
  (pen, main, trim, p) => { // Two crossed rings
    mast(pen, p.metal, 2.06);
    hoop(pen, main, 0.085, (c) => c.ellipse(0, -1.42, 0.6, 0.6, 0, 0, TAU));
    hoop(pen, trim, 0.07, (c) => c.ellipse(0, -1.42, 0.24, 0.6, 0, 0, TAU));
    tube(pen, main, 0.06, [[-0.6, -1.42], [0.6, -1.42]]);
    knob(pen, trim, 0, -2.08, 0.09);
    return [[0.42, -1.46], [-0.42, -1.46]];
  },
  (pen, main, trim, p) => { // Bow ties before a grid
    mast(pen, p.metal, 2.05);
    pen.stroke(deep(pen.look, main, 0.3), 0.035, (c) => {
      for (let i = 0; i <= 5; i++) {
        c.moveTo(-0.5 + i * 0.2, -1.98);
        c.lineTo(-0.5 + i * 0.2, -0.82);
      }
      for (let i = 0; i <= 6; i++) {
        c.moveTo(-0.5, -1.98 + i * 0.193);
        c.lineTo(0.5, -1.98 + i * 0.193);
      }
    });
    for (const y of [-1.74, -1.4, -1.06]) {
      for (const side of [-1, 1]) pen.poly(y === -1.4 ? trim : main, [[side * 0.04, y], [side * 0.62, y - 0.15], [side * 0.62, y + 0.15]]);
      knob(pen, p.metal, 0, y, 0.06);
    }
    return [[-0.3, -1.98], [0.32, -1.98]];
  },
  (pen, main, trim, p) => { // Fan
    mast(pen, p.metal, 1.5);
    pen.at(0, -1.46, 1, (fan) => {
      const spots = [0.12, 0.26, 0.4, 0.54, 0.68];
      for (const side of [-1, 1]) tube(fan, main, 0.075, [[-0.74, 0], [0.74, side * 0.6]]);
      spots.forEach((h, i) => tube(fan, i % 2 ? trim : main, 0.06, [[-0.46 + i * 0.3, -h], [-0.46 + i * 0.3, h]]));
      tube(fan, p.metal, 0.055, [[-0.82, 0], [0.82, 0]]);
    });
    return [[0.44, -2.02], [0.14, -1.88]];
  },
  (pen, main, trim, p) => { // Long loops on a boom
    mast(pen, p.metal, 1.62);
    for (const [i, x] of [-0.72, -0.36, 0, 0.36, 0.72].entries()) {
      const h = 0.52 - i * 0.05;
      hoop(pen, i % 2 ? trim : main, 0.065, (c) => c.roundRect(x - 0.1, -1.6 - h, 0.2, h * 2, 0.1));
    }
    tube(pen, p.metal, 0.07, [[-0.88, -1.6], [0.88, -1.6]]);
    return [[-0.54, -1.63], [0.54, -1.63], [0.18, -1.63]];
  },
  (pen, main, trim, p) => { // Coil
    mast(pen, p.metal, 1.4);
    pen.at(0, -1.42, 1, (coil) => {
      coil.ball(trim, -0.7, 0, 0.13, 0.56);
      tube(coil, p.metal, 0.05, [[-0.7, 0], [0.92, 0]]);
      tube(coil, main, 0.075, Array.from({ length: 41 }, (_, i): Dot => [-0.6 + i * 0.037 + Math.cos((i / 8) * TAU) * 0.08, Math.sin((i / 8) * TAU) * 0.3]), true);
      knob(coil, trim, 0.95, 0, 0.075);
    }, -0.2);
    return [[-0.6, -1.92], [0.86, -1.7]];
  },
  (pen, main, trim, p) => { // Star of rods
    mast(pen, p.metal, 1.5);
    for (let i = 0; i < 10; i++) {
      const [c, s] = [Math.cos((i / 10) * TAU - Math.PI / 2), Math.sin((i / 10) * TAU - Math.PI / 2)];
      tube(pen, i % 2 ? main : trim, 0.06, [[0, -1.5], [c * 0.66, -1.5 + s * 0.66]]);
      knob(pen, i % 2 ? trim : main, c * 0.68, -1.5 + s * 0.68, 0.075);
    }
    pen.ball(main, 0, -1.5, 0.17);
    return [[0, -2.24], [0.64, -1.78]];
  },
  (pen, main, trim, p) => { // Bent grid
    mast(pen, p.metal, 1.2);
    pen.at(0, -1.42, 1, (grid) => {
      const edge = (t: number, bow: number): Dot => [Math.cos(t) * 0.1 + bow * 0.62, Math.sin(t) * 0.62];
      grid.poly(light(pen.look, main, 0.5), [[-0.7, -0.62], [0.42, -0.62], [0.7, 0], [0.42, 0.62], [-0.7, 0.62], [-0.46, 0]]);
      for (let i = 0; i <= 6; i++) {
        const x = -0.7 + i * 0.187;
        grid.curve(main, 0.05, [[x, -0.62], [x + 0.26, 0], [x, 0.62]]);
      }
      for (const t of [-0.62, -0.31, 0, 0.31, 0.62]) grid.line(main, 0.05, [-0.7 + 0.24 * (1 - (t / 0.62) ** 2), t], [0.42 + 0.28 * (1 - (t / 0.62) ** 2), t]);
      tube(grid, trim, 0.055, [edge(0, 0), [-0.86, 0]]);
      knob(grid, trim, -0.88, 0, 0.11);
    });
    return [[-0.3, -2.06], [0.26, -2.06]];
  },
  (pen, main, trim, p) => { // Harp
    mast(pen, p.metal, 1.0);
    tube(pen, main, 0.09, [[-0.7, -0.94], [0.7, -0.94], [0.7, -2.02], [-0.7, -2.02], [-0.7, -0.94]]);
    for (let i = 1; i < 7; i++) pen.line(i % 2 ? trim : p.metal, 0.05, [-0.7 + i * 0.2, -1.98], [-0.7 + i * 0.2, -0.98]);
    for (const [x, y] of [[-0.7, -2.02], [0.7, -2.02], [-0.7, -0.94], [0.7, -0.94]]) knob(pen, trim, x, y, 0.08);
    return [[-0.36, -2.06], [0.1, -2.06], [0.44, -2.06]];
  },
  (pen, main, trim, p) => { // Diamonds, one above the other
    mast(pen, p.metal, 2.16);
    for (const [i, y] of [-0.98, -1.4, -1.82].entries()) {
      const w = 0.62 - i * 0.12;
      tube(pen, i === 1 ? trim : main, 0.08, [[-w, y], [0, y - 0.21], [w, y], [0, y + 0.21], [-w, y]]);
      for (const side of [-1, 1]) knob(pen, i === 1 ? main : trim, side * w, y, 0.07);
    }
    return [[0, -2.2], [0.6, -1.03], [-0.48, -1.45]];
  },
  (pen, main, trim, p) => { // Cone of rods under a disc
    mast(pen, p.metal, 1.5);
    for (let i = 0; i < 7; i++) {
      const x = -0.66 + i * 0.22;
      tube(pen, i % 2 ? trim : main, 0.055, [[x * 0.12, -1.62], [x, -0.86]]);
      knob(pen, i % 2 ? main : trim, x, -0.84, 0.055);
    }
    pen.ball(main, 0, -1.72, 0.62, 0.14);
    pen.disc(light(pen.look, main, 0.4), -0.06, -1.75, 0.46, 0.07);
    knob(pen, trim, 0, -1.9, 0.08);
    return [[-0.36, -1.82], [0.34, -1.82]];
  },
];

// ── What the birds do ─────────

const umbrella = (pen: Pen, color: string, trim: string, x: number, y: number) => {
  tube(pen, trim, 0.04, [[x, y], [x, y - 0.74]]);
  pen.form(color, (c) => {
    c.moveTo(x - 0.62, y - 0.7);
    c.bezierCurveTo(x - 0.5, y - 1.3, x + 0.5, y - 1.3, x + 0.62, y - 0.7);
    for (let i = 0; i < 4; i++) c.quadraticCurveTo(x + 0.62 - i * 0.31 - 0.155, y - 0.84, x + 0.62 - (i + 1) * 0.31, y - 0.7);
    c.closePath();
  });
  for (const side of [-1, 1]) pen.form(trim, (c) => {
    c.moveTo(x, y - 1.14);
    c.quadraticCurveTo(x + side * 0.2, y - 1.02, x + side * 0.31, y - 0.7);
    c.quadraticCurveTo(x + side * 0.155, y - 0.84, x, y - 0.7);
    c.closePath();
  }, 0);
};

const note = (pen: Pen, color: string, x: number, y: number, double: boolean) => {
  const w = 0.045;
  pen.disc(color, x, y, 0.09, 0.07, -0.4);
  pen.line(color, w, [x + 0.075, y - 0.02], [x + 0.075, y - 0.34]);
  if (double) {
    pen.disc(color, x + 0.28, y - 0.06, 0.09, 0.07, -0.4);
    pen.line(color, 0.075, [x + 0.075, y - 0.34], [x + 0.355, y - 0.4], [x + 0.355, y - 0.39]);
    pen.line(color, w, [x + 0.355, y - 0.08], [x + 0.355, y - 0.4]);
  } else pen.curve(color, w, [[x + 0.075, y - 0.34], [x + 0.17, y - 0.26], [x + 0.16, y - 0.16]]);
};

interface Act {
  pen: Pen;
  p: Paints;
  kind: BirdKind;
  roll: number;
  extras: boolean;
}

/** One bird with what it has to do. The pen stands at its feet. */
function perform({ pen, p, kind, roll, extras }: Act) {
  const sings = roll < 0.45;
  birdOf(pen, kind, p, sings ? 'sing' : roll > 0.9 ? 'sleep' : 'calm');
  if (!extras) return;
  if (kind === 'stork') { // Spanner in the beak
    pen.at(0.92, -1.5, 1, (tool) => {
      tool.limb(p.metal, [[0, -0.3], [0, 0.26]], [0.045, 0.045]);
      for (const y of [-0.38, 0.34]) hoop(tool, p.metal, 0.07, (c) => c.arc(0, y, 0.09, y < 0 ? -0.9 : 2.2, y < 0 ? 4 : 7.1));
    }, 0.4);
  } else if (kind === 'pigeon') umbrella(pen, p.red, p.paper, 0.16, -0.42);
  else if (kind === 'owl' && roll > 0.4) { // Listens in
    pen.arc(p.red, 0.07, 0, -0.8, 0.4, Math.PI * 1.08, Math.PI * 1.92);
    for (const side of [-1, 1]) pen.ball(p.red, side * 0.38, -0.76, 0.09, 0.14);
  } else if (kind === 'magpie') { // Stole a screw nut
    hoop(pen, p.gold, 0.055, (c) => c.arc(0.72, -0.64, 0.08, 0, TAU));
  } else if (kind === 'gull' && roll > 0.4) {
    pen.at(0.72, -0.7, 0.34, (fish) => {
      fish.poly(p.blue, [[-0.34, 0], [-0.68, -0.26], [-0.6, 0], [-0.68, 0.26]]);
      fish.blob(p.blue, [[-0.44, 0], [0, -0.26], [0.46, 0.02], [0, 0.26]]);
      fish.disc(p.paper, 0.24, -0.05, 0.07);
    }, 1.2);
  }
}

// ── Windows with the programme ─────────

const SCREENS: readonly ((pen: Pen, p: Paints) => void)[] = [
  (pen, p) => { // Fish film
    pen.at(0.02, 0.02, 0.17, (fish) => {
      fish.facet(p.gold, [-0.4, 0], [-0.9, -0.4], [-0.8, 0], [-0.9, 0.4]);
      fish.disc(p.gold, 0, 0, 0.7, 0.42);
      fish.disc(p.dark, 0.36, -0.08, 0.09);
    });
  },
  (pen, p) => { // Rolled picture
    for (const [i, y] of [-0.1, 0, 0.1].entries()) pen.curve(i === 1 ? p.red : p.paper, 0.035, [-0.19, -0.1, 0, 0.1, 0.19].map((x, k): Dot => [x, y + (k % 2 ? 0.035 : -0.035)]));
  },
  (pen, p) => { // The worm show
    pen.curve(p.pink, 0.075, [[-0.16, 0.08], [-0.08, -0.05], [0.02, 0.07], [0.1, -0.08], [0.16, -0.07]]);
    pen.disc(p.dark, 0.16, -0.08, 0.016);
  },
  (pen, p) => { // Weather
    pen.disc(p.gold, -0.06, -0.03, 0.08);
    pen.form(p.paper, (c) => {
      c.arc(0.0, 0.05, 0.06, 0, TAU);
      c.arc(0.09, 0.03, 0.075, 0, TAU);
    }, 0);
  },
];

const tellyOf = (pen: Pen, p: Paints, x: number, y: number, size: number, show: number) =>
  pen.at(x, y, size, (set) => {
    for (const side of [-1, 1]) set.line(p.dark, 0.035, [0, -0.44], [side * 0.18, -0.64]);
    set.box(p.wood, -0.34, -0.46, 0.68, 0.46, 0.06);
    set.flat(toned(pen.look, p.blue, 0.3), -0.27, -0.4, 0.54, 0.34, 0.07);
    set.at(0, -0.23, 1, (screen) => SCREENS[show % SCREENS.length](screen, p));
  });

type Room = (pen: Pen, p: Paints, wear: Outfit, show: number) => void;

/** Seen through a window from -0.6 to 0.6 and from -0.95 up to 0 */
const ROOMS: readonly Room[] = [
  (pen, p) => { // The cat has chosen the film
    tellyOf(pen, p, 0.24, -0.02, 1.05, 0);
    pen.at(-0.24, 0.02, 0.62, (cat) => {
      cat.limb(p.dark, [[0.1, -0.06], [0.46, -0.05], [0.56, -0.26]], [0.07, 0.06, 0.04]);
      cat.blob(p.dark, [[0, -0.7], [0.24, -0.46], [0.32, -0.1], [0.2, 0.06], [-0.2, 0.06], [-0.32, -0.1], [-0.24, -0.46]]);
      cat.poly(p.dark, [[-0.25, -0.78], [-0.24, -1.12], [-0.06, -0.94], [0.06, -0.94], [0.24, -1.12], [0.25, -0.78]]);
      cat.ball(p.dark, 0, -0.76, 0.27, 0.24);
    });
  },
  (pen, p, wear) => { // Hits the set on its side
    tellyOf(pen, p, 0.2, 0, 1.1, 1);
    pen.at(-0.32, 0.36, 1.12, (body) => drawPerson(body, wear, { hip: [-0.04, -0.45], neck: [-0.02, -0.77], hands: [[0.22, -0.5], [0.24, -0.86]], feet: [[-0.1, 0], [0.08, 0]], mood: 'grim' }));
    for (const [x, y] of [[-0.12, -0.7], [-0.02, -0.76], [0.08, -0.72]] as const) pen.line(p.red, 0.03, [x, y], [x + (x + 0.02) * 0.6, y - 0.08]);
  },
  (pen, p, wear, show) => { // Watches from a chair
    tellyOf(pen, p, 0.3, -0.02, 1, show);
    pen.at(-0.26, 0.24, 0.98, (body) => drawPerson(body, wear, { hip: [-0.08, -0.36], neck: [-0.1, -0.68], hands: [[0.12, -0.42], [0.2, -0.5]], feet: [[0.2, -0.02], [0.26, 0]], mood: 'wow' }, (hand) => hand.box(p.dark, 0.16, -0.56, 0.16, 0.05, 0.01)));
    pen.box(p.red, -0.6, -0.42, 0.18, 0.5, 0.06);
    pen.box(p.red, -0.6, -0.12, 0.52, 0.2, 0.05);
  },
  (pen, p, wear) => { // Leans out to see who is up there
    pen.at(-0.04, 0.42, 1.24, (body) => drawPerson(body, { ...wear, dress: 'trousers' }, { hip: [0, -0.45], neck: [0.02, -0.77], hands: [[-0.2, -0.42], [0.2, -0.95]], feet: [[-0.1, 0], [0.08, 0]], nod: -0.4, mood: 'wow' }));
  },
  (pen, p) => { // Nobody home but the lamp and a fern
    for (const [x, y] of [[-0.44, -0.4], [-0.32, -0.6], [-0.14, -0.58], [-0.04, -0.36]] as const) pen.limb(p.leaf, [[-0.24, -0.16], [mix(-0.24, x, 0.6), y - 0.04], [x, y]], [0.02, 0.06, 0.012]);
    pen.poly(p.red, [[-0.36, -0.2], [-0.12, -0.2], [-0.16, 0.02], [-0.32, 0.02]]);
    pen.line(p.dark, 0.035, [0.28, -0.96], [0.28, -0.66]);
    pen.poly(p.gold, [[0.2, -0.68], [0.36, -0.68], [0.5, -0.46], [0.06, -0.46]]);
  },
];

// ── Houses ─────────

interface House {
  x: number;
  w: number;
  /** Height of the eaves above the line of the row */
  eave: number;
  kind: number;
  /** Height of the roof */
  high: number;
}

const roofAt = ({ kind, high }: House, u: number) => {
  if (kind === 0) return high * (1 - Math.abs(2 * u - 1));
  if (kind === 1) return 0.14;
  if (kind === 2) return high * Math.min(1, u / 0.16, (1 - u) / 0.16);
  if (kind === 3) return high * (0.12 + 0.88 * u);
  return high * Math.sqrt(Math.max(0, 1 - (2 * u - 1) ** 2));
};

function roofShape(house: House): Dot[] {
  const { x, w, eave, kind } = house;
  const over = kind === 1 ? 0.04 : 0.09;
  const steps = kind === 4 ? 14 : kind === 0 ? 2 : kind === 2 ? 1 : 1;
  const stops = kind === 2 ? [0, 0.16, 0.84, 1] : kind === 1 ? [0, 1] : Array.from({ length: steps + 1 }, (_, i) => i / steps);
  const top = stops.map((u): Dot => [x - over + u * (w + over * 2), -eave - roofAt(house, u)]);
  return [[x - over, -eave + 0.03], ...top, [x + w + over, -eave + 0.03]];
}

function drawRoof(pen: Pen, house: House, color: string, dots: boolean) {
  const { x, w, eave, kind, high } = house;
  const shape = roofShape(house);
  const trace = (c: Ctx) => {
    for (const point of shape) c.lineTo(...point);
    c.closePath();
  };
  pen.form(color, trace);
  if (kind === 1 || pen.pixel < 24) return;
  pen.clip(trace, () => {
    const tone = deep(pen.look, color, 0.24);
    if (kind === 3 || kind === 4) for (let i = 1; i < 9; i++) pen.line(tone, 0.035, [x + (i / 9) * w, -eave], [x + (i / 9) * w, -eave - high]);
    else {
      const step = 0.2;
      for (let j = 0; j * step < high; j++) for (let i = -1; i * step < w; i++) {
        const [cx, cy] = [x + (i + (j % 2 ? 0.5 : 0)) * step, -eave - j * step];
        if (dots) pen.arc(tone, 0.028, cx, cy - step, step / 2, 0, Math.PI);
        else pen.line(tone, 0.028, [cx, cy], [cx, cy - step], [cx + step, cy - step]);
      }
    }
  });
}

// scheme-mode: semantic
export const antennaRoofBirds: PatternGenerator = {
  name: 'antenna-roof-birds',
  displayName: 'Antenna Roof Birds',
  description: 'Roofs full of aerials, dishes and cables, run by birds: a crow turns the dish, sparrows sit in the order of a song, a pigeon brings an umbrella and a stork repairs the picture that a cat watches behind a lit window.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const aerialSize = getParam(options, paramDefs, 'aerialSize');
    const wiring = getParam(options, paramDefs, 'wiring');
    const birds = getParam(options, paramDefs, 'birds');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const p = paintsOf(look);
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.146, 25);
    const [slideX, slideY, firstForm, firstBird, firstHue, stepForm, firstRoom] = rolls(forkRand(rand), 7);
    const houseAt = forkPlaces(rand);
    const birdAt = forkPlaces(rand);
    const skyAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.028);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const down = 4.95 + (aerialSize - 1) * 1.6;
    const across = 3.2;
    const offY = 1.35 + (slideY - 0.5) * 0.7;
    const colors = look.brights;
    const count = AERIALS.length;
    const stride = pick([4, 5, 7], stepForm);
    const kinds: readonly BirdKind[] = ['stork', 'sparrow', 'pigeon', 'magpie', 'owl', 'tit', 'gull', 'hoopoe'];
    const small = unit < 21;

    for (let row = Math.floor((-halfY - offY) / down); row <= Math.ceil((halfY - offY) / down) + 1; row++) {
      const base = offY + row * down;
      const shift = (slideX - 0.5) * across + wrap(row, 2) * across * 0.47;
      const cells = { from: Math.floor((-halfX - shift) / across) - 1, to: Math.ceil((halfX - shift) / across) + 1 };
      const hue = colors[wrap(row * 2 + Math.floor(firstHue * 7), colors.length)];
      const sky = night ? toned(look, lerpColor(bg, hue, 0.4), 0.13) : lerpColor(bg, hue, single ? 0.1 : 0.24);
      const top = base - down + 1.5;

      // Sky, with a bank of clouds as its upper edge
      pen.at(0, top, 1, (bank) => {
        bank.form(sky, (c) => {
          c.moveTo(-halfX - 1, 9);
          c.lineTo(-halfX - 1, 0);
          for (let i = Math.floor((-halfX - 1) / 0.9); i * 0.9 < halfX + 1; i++) {
            const [swell] = rolls(skyAt(row, i, 1), 1);
            c.arc(i * 0.9 + 0.45, 0, 0.45 + swell * 0.16, Math.PI * 1.02, Math.PI * 1.98);
          }
          c.lineTo(halfX + 1, 9);
          c.closePath();
        }, 0.022, lerpColor(sky, ink, night ? 0.5 : 0.3));
      });
      const air = night ? lerpColor(sky, pale, 0.1) : lerpColor(sky, pale, 0.55);
      const [sunX, sunLift, ...cloudRolls] = rolls(skyAt(row, 0, 2), 14);
      pen.disc(lerpColor(sky, night ? pale : p.gold, night ? 0.5 : 0.42), (sunX - 0.5) * 9, top + 1.35 + sunLift * 0.4, 0.62);
      for (let i = Math.floor(-halfX / 4) - 1; i * 4 < halfX + 2; i++) {
        const [cx, cy] = [i * 4 + cloudRolls[wrap(i, 12)] * 2.4, top + 0.75 + cloudRolls[wrap(i * 5 + 3, 12)] * 0.8];
        pen.form(air, (c) => {
          c.moveTo(cx - 0.9, cy);
          c.arc(cx - 0.5, cy - 0.1, 0.24, Math.PI * 0.8, Math.PI * 1.6);
          c.arc(cx, cy - 0.2, 0.36, Math.PI * 1.1, Math.PI * 1.85);
          c.arc(cx + 0.55, cy - 0.08, 0.24, Math.PI * 1.4, Math.PI * 0.2);
          c.closePath();
        }, 0);
      }

      // Far roofs with their own small aerials
      const far = lerpColor(sky, night ? pale : hue, night ? 0.16 : 0.34);
      for (let i = Math.floor((-halfX - 1) / 1.3); i * 1.3 < halfX + 1; i++) {
        const [rise, wide, what, lean] = rolls(skyAt(row, i, 3), 4);
        const [x, w, h] = [i * 1.3, 1.1 + wide * 0.5, 0.75 + rise * 0.7];
        pen.poly(far, [[x, base + 2.4], [x, base - h], [x + w * (what < 0.5 ? 0.5 : 0.2), base - h - 0.42], [x + w * (what < 0.5 ? 0.5 : 0.8), base - h - 0.42], [x + w, base - h], [x + w, base + 2.4]], 0);
        const [ax, ay] = [x + w * (0.3 + lean * 0.4), base - h - 0.3];
        pen.line(far, 0.05, [ax, ay], [ax, ay - 0.95]);
        for (const k of [0, 1, 2]) pen.line(far, 0.045, [ax - 0.3 + k * 0.07, ay - 0.5 - k * 0.18], [ax + 0.3 - k * 0.07, ay - 0.5 - k * 0.18]);
      }

      pen.at(0, base, 1, (town) => {
        const houses = new Map<number, House>();
        const houseOf = (i: number) => {
          const known = houses.get(i);
          if (known) return known;
          const [kind, eave, high, wide, off] = rolls(houseAt(row, i, 1), 5);
          const w = 2.5 + wide * 0.55;
          const house = { x: shift + i * across + (across - w) * off * 0.7, w, eave: eave * 0.5, kind: Math.floor((kind + wrap(i, 3)) / 3 * 5), high: 0.62 + high * 0.3 };
          houses.set(i, house);
          return house;
        };
        /** Two masts for each house */
        const mastAt = (n: number): { x: number; y: number; form: number } => {
          const i = Math.floor(n / 2);
          const house = houseOf(i);
          const u = wrap(n, 2) ? 0.76 : 0.24;
          return { x: house.x + house.w * u, y: -house.eave - roofAt(house, u) + 0.05, form: wrap(Math.floor(firstForm * count) + (n + row * 5) * stride, count) };
        };
        const tones = (n: number) => {
          const main = toned(look, colors[wrap(n + row + Math.floor(firstHue * 7), colors.length)], night ? 0.66 : single ? 0.32 : 0.44);
          return { main, trim: distinct(main, [p.gold, p.paper, p.red, ink], 100) };
        };

        // Walls, roofs, chimneys and windows
        for (let i = cells.from; i <= cells.to; i++) {
          const house = houseOf(i);
          const { x, w, eave } = house;
          const [wallRoll, chimney, scene, second, tiles, sides] = rolls(houseAt(row, i, 2), 6);
          const wear = outfitOf(look, houseAt(row, i, 3), p.glow, ['none', 'none', 'cap', 'scarf', 'beret']);
          const wallHue = colors[wrap(i * 3 + row + Math.floor(wallRoll * 2) + Math.floor(firstHue * 5), colors.length)];
          const wall = night ? toned(look, lerpColor(bg, wallHue, 0.5), 0.34) : toned(look, lerpColor(wallHue, pale, 0.35), 0.76);
          const roof = toned(look, colors[wrap(i * 3 + row + 2 + Math.floor(firstHue * 5), colors.length)], night ? 0.46 : 0.42);
          if (chimney < 0.75) { // Behind the ridge
            const cx = x + w * 0.5;
            const cy = -eave - roofAt(house, 0.5);
            town.box(deep(look, wall, 0.2), cx - 0.17, cy - 0.42, 0.34, 0.8);
            town.box(light(look, wall, 0.2), cx - 0.22, cy - 0.48, 0.44, 0.1, 0.02);
            for (const dx of [-0.09, 0.09]) town.box(roof, cx + dx - 0.055, cy - 0.66, 0.11, 0.18, 0.02);
          }
          town.box(wall, x, -eave, w, 2.6 + eave);
          town.flat(deep(look, wall, 0.12), x + w * 0.86, -eave, w * 0.14, 2.6 + eave);
          drawRoof(town, house, roof, tiles < 0.5);
          town.box(light(look, wall, 0.5), x - 0.06, -eave - 0.02, w + 0.12, 0.09, 0.03);
          for (const side of [0, 1]) {
            const cx = x + w * (side ? 0.75 : 0.25);
            const lit = wrap(i + side, 2) === 0 || second < 0.6;
            const topY = -eave + 0.3;
            town.at(cx, topY + 0.96, 1, (glass) => {
              const frame = light(look, wall, 0.7);
              glass.box(frame, -0.5, -1, 1, 1.06, 0.04);
              glass.flat(lit ? p.glow : toned(look, p.blue, night ? 0.24 : 0.4), -0.43, -0.93, 0.86, 0.9, 0.02);
              glass.clip((c) => c.rect(-0.43, -0.93, 0.86, 0.9), () => {
                if (lit && !small) glass.at(0, -0.02, 0.86, (room) => ROOMS[wrap(Math.floor(firstRoom * 5 + scene * 2) + i * 2 + side + row, ROOMS.length)](room, p, wear, Math.floor(scene * 4)));
                if (!lit) for (const dx of [-0.3, 0.02]) glass.facet(withAlpha(pale, 0.2), [dx, -0.93], [dx + 0.16, -0.93], [dx - 0.1, -0.03], [dx - 0.26, -0.03]);
              });
              if (!lit) glass.line(frame, 0.045, [0, -0.95], [0, -0.03]);
              glass.box(frame, -0.56, 0.02, 1.12, 0.1, 0.03);
              if (sides < 0.5 && lit) for (const dx of [-0.36, -0.12, 0.12, 0.36]) {
                glass.ball(p.leaf, dx, -0.0, 0.13, 0.08, 0, 0);
                glass.ball(dx % 0.24 > 0 ? p.red : p.gold, dx, -0.07, 0.07, 0.07, 0, 0.016);
              }
            });
          }
        }

        // Cables: from every mast over the roof and down into a window
        const rounded = (color: string, wide: number, ...points: Dot[]) => {
          const trace = (c: Ctx) => {
            c.moveTo(...points[0]);
            for (let k = 1; k < points.length - 1; k++) c.arcTo(...points[k], ...points[k + 1], 0.1);
            c.lineTo(...points[points.length - 1]);
          };
          hoop(town, color, wide, trace);
        };
        for (let n = cells.from * 2; n <= cells.to * 2 + 1; n++) {
          const { x, y } = mastAt(n);
          const house = houseOf(Math.floor(n / 2));
          const side = wrap(n, 2);
          const [take, wob] = rolls(houseAt(row, n, 4), 2);
          const { main, trim } = tones(n);
          const goal = house.x + house.w * (side ? 0.75 : 0.25) + (side ? 0.3 : -0.3);
          const eave = -house.eave + 0.13 + side * 0.075;
          if (take < 0.35 + wiring) rounded(main, 0.06, [x, y], [x, eave], [goal, eave], [goal, -house.eave + 0.36]);
          if (wob < wiring * 0.8) { // A second one to the other window
            const other = house.x + house.w * (side ? 0.25 : 0.75) + (side ? 0.18 : -0.18);
            const low = -house.eave + 1.42 + side * 0.09;
            const edge = house.x + (side ? house.w - 0.09 : 0.09);
            rounded(trim, 0.05, [x + 0.05, y], [x + 0.05, eave - 0.02], [edge, eave - 0.02], [edge, low], [other, low], [other, -house.eave + 1.24]);
          }
          town.box(trim, x - 0.1, y - 0.07, 0.2, 0.15, 0.03);
        }

        // Wires from mast to mast. Five in a row carry a song.
        const song = (n: number) => wrap(n + Math.floor(firstForm * 9), 4) === 1;
        const wireEnds = (n: number) => {
          const [a, b] = [mastAt(n), mastAt(n + 1)];
          return { a, b, gap: b.x - a.x };
        };
        const sag = (a: Dot, b: Dot, deepness: number, t: number): Dot => [mix(a[0], b[0], t), mix(a[1], b[1], t) + deepness * 4 * t * (1 - t)];
        const line = night ? lerpColor(sky, pale, 0.72) : lerpColor(ink, sky, 0.08);
        for (let n = cells.from * 2; n <= cells.to * 2; n++) {
          const { a, b } = wireEnds(n);
          const [take, loose, more] = rolls(houseAt(row, n, 5), 3);
          const lines = song(n) ? 5 : take < wiring ? (more < wiring - 0.3 ? 2 : 1) : 0;
          for (let k = 0; k < lines; k++) {
            const [from, to]: [Dot, Dot] = [[a.x, a.y - (0.42 + k * 0.105) * aerialSize - (song(n) ? 0 : loose * 0.2)], [b.x, b.y - (0.42 + k * 0.105) * aerialSize]];
            town.curve(line, 0.03, [0, 0.2, 0.4, 0.6, 0.8, 1].map((t) => sag(from, to, 0.1 + (song(n) ? 0 : k * 0.07), t)));
          }
        }

        // Aerials and the birds on them
        for (let n = cells.from * 2; n <= cells.to * 2 + 1; n++) {
          const { x, y, form } = mastAt(n);
          const { main, trim } = tones(n);
          const own = birdAt(row, n, 1);
          const [size, lean, who, ...own2] = rolls(own, 12);
          const big = aerialSize * (0.86 + size * 0.12);
          let places: Dot[] = [];
          town.at(x, y, big, (tool) => {
            places = AERIALS[form](tool, main, trim, p);
          }, (lean - 0.5) * 0.06);
          const at = ([px, py]: Dot): Dot => [x + px * big, y + py * big];
          if (form === DISH && birds > 0.2) {
            // The crow at the crank, and where the dish goes
            const [cx, cy] = at([0.42, -0.78]);
            tube(town, p.gold, 0.05, [[cx, cy], [cx + 0.14, cy - 0.12], [cx + 0.3, cy - 0.12]]);
            town.at(cx + 0.78, y + 0.02, 0.74, (bird) => birdOf(bird, 'crow', p, 'calm'), 0, true);
            town.arc(line, 0.045, x, cy - 0.5, 0.96 * big, -1.9, -1.1);
            for (const [angle, way] of [[-1.98, -1], [-1.02, 1]] as const) {
              const [tx, ty] = [x + Math.cos(angle) * 0.96 * big, cy - 0.5 + Math.sin(angle) * 0.96 * big];
              town.facet(line, [tx + way * 0.09, ty + 0.05], [tx - way * 0.1, ty - 0.1], [tx - way * 0.1, ty + 0.13]);
            }
          }
          const first = Math.floor(firstBird * 8) + n + row * 3 + Math.floor(who * 2);
          places.forEach((place, k) => {
            if (own2[k] >= birds * (k ? 0.62 : 1.15)) return;
            const [px, py] = at(place);
            const kind = kinds[wrap(first + k * 3, 8)];
            if (kind === 'stork' && k > 0) return;
            const s = (kind === 'stork' ? 0.62 : kind === 'sparrow' || kind === 'tit' ? 0.46 : 0.54) * (small ? 1.2 : 1);
            town.at(px, py - 0.02, s, (bird) => perform({ pen: bird, p, kind, roll: own2[k + 4], extras: k === 0 }), 0, own2[k + 7] < 0.5);
          });
        }

        // The song: sparrows as notes on five wires
        for (let n = cells.from * 2; n <= cells.to * 2; n++) if (song(n)) {
          const { a, b, gap } = wireEnds(n);
          const singers = Math.max(1, Math.round(clamp(gap / 0.36, 2, 5) * (0.4 + birds * 0.6)));
          const tune = rolls(birdAt(row, n, 2), 12);
          for (let k = 0; k < singers; k++) {
            const t = (k + 1) / (singers + 1);
            const height0 = Math.floor(tune[k] * 5);
            const [px, py] = sag([a.x, a.y - (0.42 + height0 * 0.105) * aerialSize], [b.x, b.y - (0.42 + height0 * 0.105) * aerialSize], 0.1, t);
            town.at(px, py, 0.4, (bird) => birdOf(bird, k % 3 === 2 ? 'tit' : 'sparrow', p, 'sing'));
            if (k % 2 === 1) note(town, line, px + 0.02, py - 0.62 - tune[k + 5] * 0.25, tune[k + 6] < 0.5);
          }
        }
        // Some are still on their way
        for (let i = Math.floor(-halfX / 3.1) - 1; i * 3.1 < halfX + 1; i++) {
          const [take, fx, fy, lift, way] = rolls(birdAt(row, i, 3), 5);
          if (take > birds * 0.6) continue;
          const [body, wing, tip] = way < 0.5 ? [p.paper, lerpColor(p.metal, pale, 0.3), ink] : [p.dark, light(look, p.dark, 0.16), p.dark];
          town.at(i * 3.1 + fx * 2, 1.78 - down + fy * 0.5, 0.62, (bird) => flyingBird(bird, body, wing, tip, p.gold, lift * 1.4 - 0.4), -0.12, way < 0.25 || way > 0.75);
        }
      });
    }
    ctx.restore();
  },
};
