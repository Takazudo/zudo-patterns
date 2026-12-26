import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'lorrySize', label: 'Lorry Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'load', label: 'Load', min: 0.3, max: 1, step: 0.05, defaultValue: 0.85 },
  { type: 'slider', key: 'helpers', label: 'Helpers', min: 0.2, max: 1, step: 0.05, defaultValue: 0.9 },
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

interface Home {
  p: Paints;
  look: Look;
  /** One colour of the palette for each number, not too light and not too dark */
  hue: (k: number) => string;
  roll: number;
}

type Furniture = (pen: Pen, home: Home) => void;

interface Piece { h: number; draw: Furniture }

// ── Furniture. It stands on y = 0, around x = 0. ─────────

const steam = (pen: Pen, color: string, x: number, y: number, way: number) => pen.curve(color, 0.045, [[x, y], [x + way * 0.09, y - 0.1], [x + way * 0.02, y - 0.2], [x + way * 0.1, y - 0.3]]);

const box = (pen: Pen, { p, look }: Home, x: number, y: number, w: number, h: number, tone = 0.3) => {
  const card = light(look, p.wood, tone + 0.1);
  pen.box(card, x - w / 2, y - h, w, h, 0.02);
  pen.flat(light(look, p.gold, 0.5), x - 0.05, y - h + 0.02, 0.1, h * 0.42);
  pen.line(deep(look, card, 0.3), 0.025, [x - w / 2 + 0.03, y - h + 0.07], [x + w / 2 - 0.03, y - h + 0.07]);
};

/** A box that says nothing but ticks */
const tickingBox: Furniture = (pen, home) => {
  box(pen, home, 0, 0, 0.74, 0.62, 0.16);
  const { p, look } = home;
  for (const side of [-1, 1]) for (const k of [0, 1]) pen.arc(p.red, 0.05, side * 0.3, -0.34, 0.2 + k * 0.13, side > 0 ? -0.6 : Math.PI - 0.6, side > 0 ? 0.6 : Math.PI + 0.6);
  pen.ball(look.pale, 0, -0.27, 0.15);
  pen.line(p.dark, 0.03, [0, -0.27], [0, -0.37]);
  pen.line(p.dark, 0.03, [0, -0.27], [0.07, -0.23]);
};

/** A plant that looks back */
const peepingPlant = (pen: Pen, { p, look }: Home, x: number, y: number, size: number, gaze = 1) => pen.at(x, y, size, (own) => {
  for (const [a, long] of [[-1.0, 0.62], [-0.5, 0.82], [0.02, 0.92], [0.55, 0.8], [1.05, 0.6]] as const) {
    const [dx, dy] = [Math.sin(a), -Math.cos(a)];
    own.limb(a === 0.02 ? p.leaf : a < 0 ? deep(look, p.leaf, 0.16) : light(look, p.leaf, 0.2), [[0, -0.34], [dx * long * 0.5, -0.4 + dy * long * 0.6], [dx * long * 1.05, -0.34 + dy * long * 0.86]], [0.04, 0.15, 0.03]);
  }
  for (const side of [-0.13, 0.13]) {
    own.ball(look.pale, side, -0.78, 0.11, 0.13);
    own.disc(p.dark, side + gaze * 0.04, -0.77, 0.055, 0.065);
  }
  own.poly(p.red, [[-0.28, -0.4], [0.28, -0.4], [0.21, 0], [-0.21, 0]]);
  own.box(p.red, -0.31, -0.46, 0.62, 0.14, 0.02);
});

const fishTank = (pen: Pen, { p, look }: Home, x: number, y: number) => pen.at(x, y, 1, (own) => {
  const water = light(look, p.blue, 0.5);
  own.box(water, -0.42, -0.6, 0.84, 0.6, 0.03);
  own.flat(light(look, p.gold, 0.4), -0.4, -0.1, 0.8, 0.08);
  for (const [px, h] of [[-0.28, 0.32], [0.26, 0.24]] as const) own.curve(p.leaf, 0.05, [[px, -0.08], [px + 0.05, -0.08 - h * 0.5], [px - 0.02, -0.08 - h]]);
  for (const [fx, fy, way, color] of [[-0.06, -0.34, 1, p.red], [0.16, -0.22, -1, p.gold]] as const) own.at(fx, fy, 1, (fish) => {
    fish.poly(color, [[-0.09, 0], [-0.2, -0.08], [-0.2, 0.08]], 0.016);
    fish.ball(color, 0, 0, 0.12, 0.075, 0, 0.016);
    fish.disc(p.dark, 0.06, -0.015, 0.018);
  }, 0, way < 0);
  own.line(look.pale, 0.05, [-0.4, -0.52], [0.4, -0.52]);
  own.facet(withAlpha(look.pale, 0.42), [-0.34, -0.58], [-0.22, -0.58], [-0.34, -0.12], [-0.4, -0.12]);
});

const carpetRoll = (pen: Pen, color: string, second: string, x: number, y: number, r: number) => {
  pen.ball(color, x, y, r);
  for (const [k, part] of [0.7, 0.42].entries()) pen.arc(second, r * 0.18, x, y, r * part, k, k + 5);
};

const sofaBody = (pen: Pen, { p, look }: Home, color: string, w = 1.66) => {
  const half = w / 2;
  for (const side of [-1, 1]) pen.box(p.wood, side * (half - 0.16) - 0.05, -0.1, 0.1, 0.12, 0.01);
  pen.box(color, -half + 0.08, -0.84, w - 0.16, 0.6, [0.2, 0.2, 0, 0]);
  for (const x of [-0.44, 0, 0.44]) pen.disc(deep(look, color, 0.4), x, -0.62, 0.035);
  for (const side of [-1, 1]) pen.box(light(look, color, 0.24), side < 0 ? -half + 0.16 : 0.01, -0.48, half - 0.17, 0.22, 0.07);
  pen.box(color, -half + 0.1, -0.3, w - 0.2, 0.22, 0.03);
  for (const side of [-1, 1]) pen.box(color, side * (half - 0.11) - 0.13, -0.6, 0.26, 0.52, [0.12, 0.12, 0.02, 0.02]);
};

/** Somebody who sleeps through everything */
const sleeperOn = (pen: Pen, { p, look }: Home, wear: Outfit, y: number, quilt: string) => {
  pen.box(look.pale, -0.68, y - 0.22, 0.42, 0.2, 0.09);
  pen.at(-0.42, y - 0.26, 0.17, (head) => drawHead(head, { ...wear, cap: 'none' }, 'sleep'), -1.2);
  pen.blob(quilt, [[-0.28, y - 0.02], [-0.3, y - 0.26], [-0.08, y - 0.4], [0.2, y - 0.3], [0.42, y - 0.38], [0.66, y - 0.22], [0.7, y - 0.02]]);
  pen.clip((c) => traceSmooth(c, [[-0.28, y - 0.02], [-0.3, y - 0.26], [-0.08, y - 0.4], [0.2, y - 0.3], [0.42, y - 0.38], [0.66, y - 0.22], [0.7, y - 0.02]]), () => {
    for (let i = 0; i < 5; i++) pen.line(i % 2 ? p.gold : look.pale, 0.05, [-0.2 + i * 0.22, y - 0.5], [-0.26 + i * 0.22, y]);
  });
};

const patch = (pen: Pen, color: string, second: string, kind: number, w: number, h: number, y = 0) => pen.clip((c) => c.rect(-w / 2, y - h, w, h), () => {
  const step = 0.2;
  if (kind === 0) for (let x = -w / 2; x < w / 2; x += step) pen.flat(second, x, y - h, step / 2, h);
  else if (kind === 1) for (let i = 0; i * step < w; i++) for (let j = 0; j * step < h; j++) pen.disc(second, -w / 2 + (i + 0.5) * step, y - h + (j + 0.5) * step, 0.045);
  else if (kind === 2) for (let i = -8; i < 20; i++) pen.line(second, 0.06, [-w / 2 + i * step, y], [-w / 2 + i * step + h, y - h]);
  else for (let i = 0; i * 0.3 < w; i++) for (let j = 0; j * 0.3 < h + 0.3; j++) pen.facet(second, [-w / 2 + i * 0.3, y - j * 0.3], [-w / 2 + i * 0.3 + 0.15, y - j * 0.3 - 0.13], [-w / 2 + i * 0.3 + 0.3, y - j * 0.3], [-w / 2 + i * 0.3 + 0.15, y - j * 0.3 + 0.13]);
});

const SLIM: readonly Piece[] = [
  { h: 1.86, draw: (pen, { p, look }) => { // Grandfather clock
    pen.box(p.wood, -0.23, -1.86, 0.46, 0.56, [0.2, 0.2, 0.02, 0.02]);
    pen.box(p.wood, -0.18, -1.32, 0.36, 1.12, 0.02);
    pen.box(p.wood, -0.23, -0.24, 0.46, 0.24, 0.02);
    pen.ball(look.pale, 0, -1.58, 0.16);
    pen.line(p.dark, 0.03, [0, -1.58], [0, -1.69]);
    pen.line(p.dark, 0.03, [0, -1.58], [0.08, -1.54]);
    pen.box(p.dark, -0.11, -1.2, 0.22, 0.86, 0.02, 0);
    pen.line(p.gold, 0.03, [0, -1.18], [0.04, -0.62]);
    pen.disc(p.gold, 0.04, -0.58, 0.075);
  } },
  { h: 1.3, draw: (pen, { p, look, hue }) => { // Lamp with a shade
    pen.box(p.dark, -0.18, -0.06, 0.36, 0.06, 0.02);
    pen.line(p.dark, 0.06, [0, -0.06], [0, -0.9]);
    const shade = hue(3);
    pen.poly(shade, [[-0.14, -1.3], [0.14, -1.3], [0.27, -0.82], [-0.27, -0.82]]);
    for (const x of [-0.12, 0, 0.12]) pen.line(light(look, shade, 0.6), 0.04, [x * 0.7, -1.27], [x * 1.4, -0.85]);
    pen.line(p.gold, 0.05, [-0.27, -0.82], [0.27, -0.82]);
  } },
  { h: 1.66, draw: (pen, { p, look, hue }) => { // Two carpets on end
    for (const [k, x] of [-0.12, 0.12].entries()) {
      const color = hue(k + 1);
      pen.box(color, x - 0.12, -1.6 + k * 0.18, 0.24, 1.6 - k * 0.18, 0.04);
      for (const y of [-1.2, -0.8, -0.4]) pen.line(light(look, color, 0.6), 0.07, [x - 0.1, y], [x + 0.1, y + 0.06]);
      carpetRoll(pen, light(look, color, 0.2), p.dark, x, -1.6 + k * 0.18, 0.12);
    }
  } },
  { h: 0.86, draw: (pen, { p, look }) => { // Bird cage
    pen.box(p.wood, -0.22, -0.06, 0.44, 0.06, 0.02);
    pen.ball(p.red, 0.02, -0.28, 0.1, 0.13);
    pen.disc(look.ink, 0.06, -0.34, 0.02);
    pen.poly(p.gold, [[0.1, -0.35], [0.18, -0.31], [0.1, -0.28]], 0.014);
    for (const x of [-0.2, -0.1, 0, 0.1, 0.2]) pen.curve(p.gold, 0.026, [[x, -0.06], [x, -0.46], [x * 0.5, -0.7], [0, -0.76]]);
    pen.arc(p.gold, 0.03, 0, -0.8, 0.05, 0, TAU);
  } },
];

const HALF: readonly Piece[] = [
  { h: 1.86, draw: (pen, { p, look, hue }) => { // Wardrobe with a sleeve in the door
    const color = hue(0);
    pen.box(color, -0.48, -1.86, 0.96, 1.86, 0.03);
    pen.box(light(look, color, 0.22), -0.52, -1.92, 1.04, 0.14, 0.04);
    for (const side of [-1, 1]) {
      pen.box(light(look, color, 0.22), side * 0.23 - 0.18, -1.66, 0.36, 1.36, 0.02, 0.02);
      pen.disc(p.gold, side * 0.07, -0.96, 0.04);
    }
    pen.limb(p.gold, [[0.02, -0.7], [0.1, -0.5], [0.05, -0.28]], [0.05, 0.07, 0.06]);
    pen.line(p.dark, 0.02, [0, -1.72], [0, -0.1]);
  } },
  { h: 0.94, draw: (pen, { p, look, hue }) => { // Drawers with a cat inside
    const color = hue(2);
    pen.box(color, -0.48, -0.9, 0.96, 0.9, 0.02);
    for (const y of [-0.82, -0.54, -0.26]) {
      pen.box(light(look, color, 0.26), -0.42, y, 0.84, 0.22, 0.02, 0.02);
      for (const x of [-0.2, 0.2]) pen.disc(p.gold, x, y + 0.11, 0.032);
    }
    pen.poly(p.dark, [[-0.12, -0.54], [-0.11, -0.74], [-0.02, -0.65], [0.08, -0.65], [0.17, -0.74], [0.18, -0.54]], 0.02);
    for (const x of [-0.02, 0.08]) pen.disc(p.gold, x, -0.6, 0.022);
    pen.box(light(look, color, 0.4), -0.45, -0.55, 0.9, 0.24, 0.02);
    for (const x of [-0.2, 0.2]) pen.disc(p.gold, x, -0.43, 0.034);
  } },
  { h: 0.92, draw: (pen, { p, look, hue, roll }) => { // Armchair
    const color = hue(4);
    for (const side of [-1, 1]) pen.box(p.wood, side * 0.3 - 0.04, -0.08, 0.08, 0.1, 0.01);
    pen.box(color, -0.36, -0.92, 0.72, 0.7, [0.22, 0.22, 0, 0]);
    patch(pen, color, light(look, color, 0.6), Math.floor(roll * 3) === 1 ? 1 : 3, 0.62, 0.34, -0.46);
    pen.box(light(look, color, 0.3), -0.3, -0.46, 0.6, 0.18, 0.06);
    pen.box(color, -0.34, -0.3, 0.68, 0.24, 0.02);
    for (const side of [-1, 1]) pen.box(color, side * 0.37 - 0.11, -0.58, 0.22, 0.52, [0.1, 0.1, 0.02, 0.02]);
  } },
  { h: 1.42, draw: (pen, { p, look }) => { // Fridge with drawings
    pen.box(light(look, p.blue, 0.66), -0.4, -1.4, 0.8, 1.4, 0.07);
    pen.line(deep(look, p.metal, 0.2), 0.03, [-0.39, -0.94], [0.39, -0.94]);
    for (const y of [-1.24, -0.8]) pen.line(p.metal, 0.06, [-0.28, y], [-0.28, y + 0.2]);
    pen.box(look.pale, -0.06, -0.8, 0.32, 0.36, 0.01);
    pen.disc(p.gold, 0.04, -0.7, 0.05);
    pen.facet(p.red, [0.02, -0.5], [0.12, -0.64], [0.22, -0.5]);
    pen.disc(p.red, 0.1, -0.8, 0.035);
  } },
  { h: 1.06, draw: (pen, home) => { // Boxes
    box(pen, home, -0.16, 0, 0.62, 0.5, 0.2);
    box(pen, home, 0.33, 0, 0.32, 0.36, 0.44);
    box(pen, home, 0.06, -0.5, 0.78, 0.5, 0.36);
  } },
  { h: 0.62, draw: tickingBox },
  { h: 0.6, draw: (pen, home) => fishTank(pen, home, 0, 0) },
];

const WIDE: readonly Piece[] = [
  { h: 1.12, draw: (pen, { p, look }) => { // Piano
    const color = p.dark;
    pen.box(color, -0.8, -1.12, 1.6, 0.56, 0.03);
    pen.box(light(look, color, 0.2), -0.84, -1.16, 1.68, 0.1, 0.02);
    for (const side of [-1, 1]) pen.box(color, side * 0.72 - 0.08, -0.56, 0.16, 0.56, 0.02);
    pen.box(color, -0.68, -0.46, 1.36, 0.46, 0.02);
    pen.box(look.pale, -0.8, -0.6, 1.6, 0.16, 0.01);
    for (let i = 0; i < 11; i++) if (i % 7 !== 2 && i % 7 !== 6) pen.flat(color, -0.71 + i * 0.133, -0.6, 0.06, 0.09);
    for (const x of [-0.12, 0.12]) pen.ball(p.gold, x, -0.05, 0.05, 0.03);
  } },
  { h: 0.86, draw: (pen, home) => sofaBody(pen, home, home.hue(1)) },
  { h: 0.74, draw: (pen, { p, look }) => { // Bath with a duck
    for (const side of [-1, 1]) pen.ball(p.gold, side * 0.5, -0.05, 0.08, 0.06);
    pen.ball(p.gold, 0.2, -0.76, 0.13, 0.1);
    pen.ball(p.gold, 0.31, -0.88, 0.085);
    pen.poly(p.red, [[0.38, -0.9], [0.49, -0.86], [0.38, -0.83]], 0.014);
    pen.disc(p.dark, 0.33, -0.9, 0.018);
    pen.form(look.pale, (c) => {
      c.moveTo(-0.76, -0.66);
      c.lineTo(0.76, -0.66);
      c.bezierCurveTo(0.76, -0.1, 0.5, -0.08, 0.3, -0.08);
      c.lineTo(-0.3, -0.08);
      c.bezierCurveTo(-0.5, -0.08, -0.76, -0.1, -0.76, -0.66);
    });
    pen.box(look.pale, -0.84, -0.74, 1.68, 0.12, 0.05);
    pen.arc(deep(look, look.pale, 0.2), 0.05, 0, -0.62, 0.54, 0.5, 1.3);
  } },
  { h: 0.66, draw: (pen, { p, look, hue }) => { // Mattresses
    for (const k of [0, 1, 2]) {
      const color = k % 2 ? hue(k + 2) : light(look, hue(k), 0.4);
      pen.box(color, -0.83 + k * 0.03, -0.22 * (k + 1), 1.62 - k * 0.02, 0.21, 0.07);
      for (let i = 0; i < 9; i++) pen.line(k % 2 ? light(look, color, 0.6) : p.red, 0.035, [-0.68 + i * 0.17, -0.22 * (k + 1) + 0.03], [-0.68 + i * 0.17, -0.22 * k - 0.04]);
    }
  } },
  { h: 0.68, draw: (pen, { p, look, hue }) => { // Rolls of carpet from the end
    for (const [k, [x, y]] of [[-0.58, -0.2], [-0.19, -0.2], [0.2, -0.2], [0.6, -0.2], [-0.38, -0.51], [0.02, -0.51], [0.42, -0.51]].entries()) carpetRoll(pen, hue(k), k % 2 ? look.pale : p.dark, x, y + 0.01, 0.195);
  } },
  { h: 0.8, draw: (pen, { p, look }) => { // A table on its back, with chairs between the legs
    for (const x of [-0.7, -0.3, 0.3, 0.7]) pen.limb(p.wood, [[x, -0.12], [x * 1.04, -0.78]], [0.06, 0.035]);
    pen.box(light(look, p.wood, 0.2), -0.84, -0.15, 1.68, 0.15, 0.03);
    pen.box(p.red, -0.2, -0.62, 0.4, 0.46, 0.03);
    pen.line(light(look, p.red, 0.5), 0.05, [-0.12, -0.52], [0.12, -0.52]);
    for (const x of [-0.5, 0.5]) pen.ball(p.gold, x, -0.27, 0.12);
  } },
];

/** The last thing on top, when all is packed */
const CROWNS: readonly Furniture[] = [
  (pen, home) => {
    sofaBody(pen, home, home.hue(5));
  },
  (pen, home) => peepingPlant(pen, home, 0, 0, 0.96, home.roll < 0.5 ? 1 : -1),
  (pen, { p }) => { // Bicycle
    for (const x of [-0.42, 0.42]) {
      pen.arc(p.dark, 0.07, x, -0.32, 0.29, 0, TAU);
      for (let i = 0; i < 4; i++) pen.line(p.metal, 0.018, [x + Math.cos(i * 0.785) * 0.26, -0.32 + Math.sin(i * 0.785) * 0.26], [x - Math.cos(i * 0.785) * 0.26, -0.32 - Math.sin(i * 0.785) * 0.26]);
    }
    tube(pen, p.red, 0.06, [[-0.42, -0.32], [-0.16, -0.72], [0.3, -0.72], [0.02, -0.32], [-0.42, -0.32]]);
    tube(pen, p.red, 0.06, [[0.42, -0.32], [0.28, -0.86], [0.42, -0.9]]);
    tube(pen, p.red, 0.05, [[0.02, -0.32], [-0.2, -0.84]]);
    pen.box(p.dark, -0.34, -0.9, 0.28, 0.08, 0.04);
  },
  (pen, { p, look }) => drawCatAt(pen, light(look, p.gold, 0.2), p.dark),
];

function drawCatAt(pen: Pen, fur: string, dark: string) {
  pen.at(0, 0, 0.8, (cat) => drawCat(cat, fur, dark, 'sleep'));
}

// ── The lorry: 5.4 units long, it drives to the right ─────────

const BED = -0.92;

const DECK: readonly [number, number] = [-2.64, 1.16];

const SPLITS: readonly (readonly (0 | 1 | 2)[])[] = [[1, 2, 1], [2, 0, 1, 0], [0, 1, 2, 0], [1, 1, 2], [2, 2, 0], [0, 2, 1, 0], [2, 1, 1]];

const WIDTHS = [0.52, 1.04, 1.72] as const;

function drawLorry(pen: Pen, home: Home, { places, sleeper, dozes, driver, high, crowns, split, first }: { places: Rand; dozes: boolean; sleeper: Outfit; driver: Outfit; high: number; crowns: boolean; split: number; first: number }) {
  const { p, look, hue } = home;
  const body = hue(0);
  const trim = distinct(body, [p.paper, p.gold, p.red, p.blue], 90);
  const own = rolls(places, 40);
  // The load, one column after the other
  const columns = SPLITS[Math.min(SPLITS.length - 1, Math.floor(split * SPLITS.length))];
  const total = columns.reduce<number>((sum, kind) => sum + WIDTHS[kind], 0);
  const spread = (DECK[1] - DECK[0]) / total;
  let x = DECK[0];
  const tops: { x: number; y: number; kind: number }[] = [];
  let used = Math.floor(first * 60);
  columns.forEach((kind, c) => {
    const w = WIDTHS[kind] * spread;
    let y = BED;
    const list = [SLIM, HALF, WIDE][kind];
    for (let k = 0; k < 5; k++) {
      const piece = list[wrap(used + c * 2 + k * (kind === 2 ? 1 : 3), list.length)];
      if (k > 0 && BED - (y - piece.h) > high + own[c] * 0.4) continue;
      const base = y;
      pen.at(x + w / 2, base, 1, (thing) => piece.draw(thing, { ...home, hue: (n) => hue(n + c * 2 + k * 3 + 1), roll: own[c * 5 + k] }), (own[c * 5 + k + 10] - 0.5) * (k ? 0.05 : 0));
      y -= piece.h;
    }
    used += 1;
    tops.push({ x: x + w / 2, y, kind });
    x += w;
  });
  if (crowns) {
    let wide = true;
    for (const [k, { x: at, y, kind }] of tops.entries()) {
      const choice = kind === 2 ? (wide && dozes ? 0 : 1 + wrap(Math.floor(first * 7) + k, 3)) : kind === 1 ? 1 + Math.floor(own[k + 30] * 3) : -1;
      if (kind === 2) wide = false;
      if (choice < 0 || (kind === 1 && own[k + 34] < 0.25)) continue;
      pen.at(at, y, choice === 2 && kind === 1 ? 0.86 : choice === 3 ? 1.2 : 1, (thing) => {
        CROWNS[choice](thing, { ...home, hue: (n) => hue(n + k), roll: own[k + 20] });
        if (choice === 0) sleeperOn(thing, home, sleeper, -0.44, hue(k + 2));
      });
    }
  }
  // Ropes hold the load
  const peak = Math.min(...tops.map(({ y }) => y));
  for (const at of [DECK[0] + 1.1, DECK[1] - 1.05]) {
    const under = tops.reduce((best, top) => (Math.abs(top.x - at) < Math.abs(best.x - at) ? top : best));
    pen.line(light(look, p.wood, 0.5), 0.05, [at, BED], [at, Math.max(under.y, peak) + 0.02]);
  }
  // Bed, side boards, wheels
  pen.box(p.dark, -2.72, -0.72, 5.2, 0.2, 0.03);
  pen.box(body, DECK[0] - 0.1, BED - 0.1, DECK[1] - DECK[0] + 0.2, 0.42, 0.03);
  const kind = Math.floor(own[38] * 3);
  for (let i = 0; i < 9; i++) {
    const at = DECK[0] + 0.24 + i * 0.418;
    if (kind === 0) pen.facet(trim, [at - 0.15, BED + 0.11], [at, BED - 0.04], [at + 0.15, BED + 0.11], [at, BED + 0.26]);
    else if (kind === 1) pen.facet(trim, [at - 0.16, BED + 0.28], [at - 0.02, BED + 0.28], [at + 0.14, BED - 0.07], [at, BED - 0.07]);
    else pen.arc(trim, 0.07, at, BED + 0.25, 0.15, Math.PI, 0);
  }
  // Cab
  pen.form(body, (c) => {
    c.moveTo(1.36, -0.5);
    c.lineTo(1.36, -1.98);
    c.quadraticCurveTo(1.36, -2.12, 1.5, -2.12);
    c.lineTo(2.14, -2.12);
    c.quadraticCurveTo(2.3, -2.12, 2.36, -1.98);
    c.lineTo(2.62, -1.32);
    c.lineTo(2.78, -1.18);
    c.lineTo(2.78, -0.5);
    c.closePath();
  });
  pen.facet(trim, [1.38, -1.12], [2.76, -1.12], [2.76, -0.92], [1.38, -0.92]);
  const glass = [[1.56, -1.9], [2.12, -1.9], [2.42, -1.26], [1.56, -1.26]] as const;
  const trace = (c: Ctx) => {
    glass.forEach(([gx, gy], i) => (i ? c.lineTo(gx, gy) : c.moveTo(gx, gy)));
    c.closePath();
  };
  pen.form(light(look, p.blue, look.night ? 0.3 : 0.62), trace);
  pen.clip(trace, () => {
    pen.blob(driver.top, [[1.56, -1.2], [1.62, -1.42], [1.86, -1.44], [2.0, -1.2]], 0.02);
    pen.at(1.8, -1.58, 0.17, (head) => drawHead(head, driver, own[36] < 0.4 ? 'sing' : 'smile'));
    pen.arc(p.dark, 0.05, 2.18, -1.26, 0.14, Math.PI, TAU);
    pen.facet(withAlpha(look.pale, 0.35), [2.1, -1.95], [2.2, -1.95], [2.06, -1.2], [1.92, -1.2]);
  });
  pen.box(p.dark, 1.62, -1.04, 0.2, 0.05, 0.02, 0);
  pen.ball(light(look, p.gold, 0.5), 2.76, -0.92, 0.08, 0.13);
  pen.box(p.metal, 2.56, -0.62, 0.34, 0.16, 0.04);
  for (const at of [-1.9, -1.02, 2.0]) {
    pen.form(body, (c) => {
      c.arc(at, -0.42, 0.56, Math.PI, 0);
      c.closePath();
    });
    pen.ball(p.dark, at, -0.42, 0.42);
    pen.ball(p.metal, at, -0.42, 0.2);
    pen.disc(trim, at, -0.42, 0.09);
  }
}

// ── Helpers on foot ─────────

interface Crew { home: Home; dress: (k: number) => Outfit }

interface Errand { wide: number; draw: (pen: Pen, crew: Crew) => void }

const TALL = 1.62;

const SMALL = 1.12;

const walks = (hands: Pose['hands'], more: Partial<Pose> = {}): Pose => ({ hip: [0, -0.45], neck: [0.02, -0.77], hands, feet: [[-0.15, -0.02], [0.15, 0]], legs: [-1, -1], soles: [0.3, 0], ...more });

const body = (pen: Pen, { dress }: Crew, k: number, x: number, size: number, pose: Pose, mirror = false, more: Partial<Outfit> = {}, held?: (pen: Pen) => void) => pen.at(x, 0, size, (own) => drawPerson(own, { ...dress(k), ...more }, pose, held), 0, mirror);

const ERRANDS: readonly Errand[] = [
  { wide: 3.1, draw: (pen, crew) => { // A sofa, and the one who still sleeps on it
    const { home } = crew;
    body(pen, crew, 0, -1.16, TALL, walks([[0.2, -0.5], [0.26, -0.48]], { mood: 'blow', neck: [-0.03, -0.77] }), false, { dress: 'trousers' });
    body(pen, crew, 1, 1.16, TALL, walks([[0.2, -0.5], [0.26, -0.48]], { mood: 'grim', neck: [-0.03, -0.77] }), true, { dress: 'trousers' });
    pen.at(0, -0.56, 1, (own) => {
      sofaBody(own, home, home.hue(2));
      sleeperOn(own, home, crew.dress(2), -0.44, home.hue(4));
      for (const k of [0, 1]) own.ball(home.look.pale, -0.2 + k * 0.16, -1.0 - k * 0.2, 0.05 + k * 0.03, 0.05 + k * 0.03, 0, 0.02);
    }, -0.05);
  } },
  { wide: 1.3, draw: (pen, crew) => { // The fish tank as a crown
    body(pen, crew, 0, 0, TALL, walks([[-0.2, -1.04], [0.22, -1.06]], { arms: [-1, 1], mood: 'smile', neck: [0, -0.78] }), false, { cap: 'none' });
    fishTank(pen, crew.home, 0.03, -1.62);
  } },
  { wide: 1.2, draw: (pen, crew) => { // The child who has packed the cat
    const { p, look } = crew.home;
    body(pen, crew, 0, -0.16, SMALL, walks([[0.24, -0.5], [0.26, -0.48]], { mood: 'smile', neck: [-0.02, -0.77] }));
    pen.at(0.3, -0.5, 1, (own) => {
      const fur = lerpColor(p.gold, p.red, 0.25);
      own.limb(fur, [[-0.2, -0.38], [-0.32, -0.62], [-0.2, -0.8]], [0.05, 0.05, 0.04]);
      own.poly(fur, [[-0.12, -0.4], [-0.13, -0.8], [0, -0.68], [0.12, -0.68], [0.25, -0.8], [0.24, -0.4]]);
      own.ball(fur, 0.06, -0.54, 0.2, 0.17);
      for (const x of [0, 0.13]) own.disc(look.ink, x, -0.57, 0.026, 0.034);
      own.disc(p.red, 0.065, -0.51, 0.022, 0.016);
      box(own, crew.home, 0, 0, 0.7, 0.44, 0.24);
      for (const side of [-1, 1]) own.poly(light(look, p.wood, 0.5), [[side * 0.35, -0.44], [side * 0.5, -0.54], [side * 0.34, -0.36]], 0.02);
    });
  } },
  { wide: 1.4, draw: (pen, crew) => { // The plant looks back over a shoulder
    body(pen, crew, 0, 0.14, TALL, walks([[0.12, -0.52], [0.2, -0.56]], { mood: 'smile' }));
    peepingPlant(pen, crew.home, -0.28, -0.82, 0.96, -1);
    pen.ball(crew.dress(0).skin, -0.1, -0.86, 0.06);
  } },
  { wide: 1.5, draw: (pen, crew) => { // Too many boxes
    const { home } = crew;
    body(pen, crew, 0, -0.2, TALL, walks([[0.22, -0.44], [0.26, -0.42]], { neck: [-0.05, -0.76], nod: -0.2, mood: 'blow' }));
    pen.at(0.3, -0.62, 1, (own) => {
      box(own, home, 0, 0, 0.76, 0.42, 0.2);
      box(own, home, 0.06, -0.42, 0.6, 0.38, 0.4);
      own.at(0.02, -0.8, 1, (top) => box(top, home, 0, 0, 0.66, 0.36, 0.12), 0.08);
      own.at(0.1, -1.16, 1, (top) => {
        top.box(home.hue(1), -0.22, -0.28, 0.44, 0.28, 0.02);
        top.box(home.p.gold, -0.04, -0.28, 0.08, 0.28, 0, 0);
      }, -0.14);
    }, 0.05);
  } },
  { wide: 3.3, draw: (pen, crew) => { // A long carpet that sags
    const { p, look, hue } = crew.home;
    const color = hue(3);
    const path: Dot[] = [[-1.5, -1.3], [-0.6, -1.2], [0, -0.92], [0.6, -1.2], [1.5, -1.3]];
    body(pen, crew, 0, -1.06, TALL, walks([[-0.06, -0.86], [0.16, -0.82]], { mood: 'grim' }), false, { cap: 'none' });
    body(pen, crew, 1, 1.0, TALL, walks([[-0.06, -0.86], [0.16, -0.82]], { mood: 'sing' }), false, { cap: 'none' });
    pen.limb(color, path, [0.17, 0.17, 0.17, 0.17, 0.17]);
    for (const [k, [x, y]] of sampleLimb(path, [0], 3).entries()) if (k % 2) pen.line(k % 4 === 1 ? light(look, color, 0.6) : p.gold, 0.08, [x - 0.03, y - 0.15], [x + 0.03, y + 0.15]);
    carpetRoll(pen, light(look, color, 0.3), p.dark, 1.5, -1.3, 0.17);
    for (const [k, x] of [-0.8, 1.26].entries()) pen.ball(crew.dress(k).skin, x, -1.36, 0.055);
  } },
  { wide: 1.9, draw: (pen, crew) => { // The box that ticks, at arm's length
    const { p, look } = crew.home;
    body(pen, crew, 0, -0.42, TALL, walks([[0.34, -0.66], [0.38, -0.62]], { neck: [-0.08, -0.76], mood: 'wow', nod: -0.1 }));
    pen.at(0.44, -0.8, 1, (own) => tickingBox(own, crew.home));
    pen.at(0.62, 0, 0.76, (dog) => drawDog(dog, light(look, p.wood, 0.4), p.dark, p.red, true), 0, true);
  } },
  { wide: 1.2, draw: (pen, crew) => { // Wears the lampshade
    const { p, look, hue } = crew.home;
    body(pen, crew, 0, 0, SMALL, walks([[0.3, -0.72], [0.32, -0.86]], { arms: [-1, -1] }), false, { cap: 'none' }, (own) => own.line(p.metal, 0.05, [0.32, -0.86], [0.42, -0.4]));
    const shade = hue(5);
    pen.poly(shade, [[-0.14, -1.44], [0.18, -1.44], [0.34, -0.92], [-0.3, -0.92]]);
    for (const x of [-0.12, 0.02, 0.16]) pen.line(light(look, shade, 0.6), 0.045, [x * 0.7, -1.41], [x * 1.4, -0.95]);
    for (const x of [-0.24, -0.08, 0.08, 0.24]) pen.line(p.gold, 0.045, [x + 0.02, -0.9], [x + 0.02, -0.82]);
  } },
  { wide: 2.5, draw: (pen, crew) => { // Grandmother moves in her own chair
    const { home } = crew;
    const { p, look } = home;
    body(pen, crew, 0, -0.96, TALL, walks([[0.2, -0.46], [0.26, -0.44]], { mood: 'blow', neck: [-0.03, -0.77] }), false, { dress: 'trousers' });
    body(pen, crew, 1, 0.98, TALL, walks([[0.2, -0.46], [0.26, -0.44]], { mood: 'smile', neck: [-0.03, -0.77] }), true, { dress: 'trousers' });
    pen.at(0, -0.6, 1, (own) => {
      HALF[2].draw(own, home);
      const silver = light(look, p.stone, 0.66);
      own.at(-0.04, -0.22, 1.3, (old) => drawPerson(old, { ...crew.dress(2), cap: 'none', hair: silver, style: 2, dress: 'skirt' }, { hip: [0, -0.08], neck: [0.02, -0.4], hands: [[0.16, -0.22], [0.2, -0.24]], feet: [[0.26, 0.12], [0.32, 0.12]], legs: [-1, -1], mood: 'smile' }, (q) => {
        for (const a of [-0.6, 0.3]) q.line(p.gold, 0.02, [0.2, -0.24], [0.2 + Math.cos(a) * 0.16, -0.24 + Math.sin(a) * 0.16]);
        q.poly(p.red, [[0.14, -0.22], [0.26, -0.2], [0.24, -0.04], [0.12, -0.06]], 0.014);
      }));
    });
  } },
  { wide: 1.7, draw: (pen, crew) => { // Pulls a small cart with a big bear
    const { p, look } = crew.home;
    body(pen, crew, 0, 0.44, SMALL, walks([[-0.24, -0.5], [0.16, -0.52]], { mood: 'sing', neck: [0.05, -0.76] }));
    pen.line(p.dark, 0.045, [0.2, -0.54], [-0.2, -0.22]);
    pen.at(-0.5, -0.24, 1, (bear) => {
      const fur = light(look, p.wood, 0.24);
      for (const x of [-0.18, 0.18]) bear.ball(fur, x, -0.86, 0.1);
      bear.ball(fur, 0, -0.28, 0.27, 0.3);
      bear.ball(fur, 0, -0.68, 0.24, 0.22);
      bear.ball(light(look, fur, 0.5), 0.03, -0.62, 0.11, 0.09, 0, 0.014);
      for (const x of [-0.08, 0.1]) bear.disc(p.dark, x, -0.72, 0.028);
      bear.disc(p.dark, 0.03, -0.66, 0.035, 0.025);
      for (const x of [-0.24, 0.26]) bear.ball(fur, x, -0.08, 0.12, 0.09);
    });
    pen.box(p.red, -0.94, -0.3, 0.86, 0.16, 0.03);
    for (const x of [-0.76, -0.26]) {
      pen.ball(p.dark, x, -0.1, 0.11);
      pen.disc(p.gold, x, -0.1, 0.045);
    }
  } },
  { wide: 1.5, draw: (pen, crew) => { // A mattress that walks
    const { p, look } = crew.home;
    body(pen, crew, 0, 0.1, TALL, walks([[-0.18, -0.62], [0.22, -0.82]], { neck: [0.08, -0.74], mood: 'grim', arms: [-1, -1] }));
    pen.at(-0.3, -1.28, 1, (own) => {
      own.box(look.pale, -0.24, -0.96, 0.34, 1.96, 0.1);
      own.clip((c) => c.rect(-0.24, -0.94, 0.34, 1.92), () => {
        for (let i = 0; i < 7; i++) own.line(p.blue, 0.06, [-0.3, -0.82 + i * 0.28], [0.16, -0.76 + i * 0.28]);
      });
      own.line(p.red, 0.05, [-0.24, 0.2], [0.1, 0.2]);
    }, 0.34);
  } },
];

/** Slim enough to pass in front of a lorry */
const LONE = ERRANDS.filter(({ wide }) => wide < 1.6);

// scheme-mode: semantic
export const movingDayLorries: PatternGenerator = {
  name: 'moving-day-lorries',
  displayName: 'Moving Day Lorries',
  description: 'A whole street moves house at once: lorries packed like puzzles, a sofa with someone still asleep on it, a fish tank worn like a crown, a plant that looks back, a child who has packed the cat and a box that ticks.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const lorrySize = getParam(options, paramDefs, 'lorrySize');
    const load = getParam(options, paramDefs, 'load');
    const helpers = getParam(options, paramDefs, 'helpers');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const p = paintsOf(look);
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.1, 18) * lorrySize;
    const [slideX, slideY, firstHue, firstErrand, wayRoll] = rolls(forkRand(rand), 5);
    const cellAt = forkPlaces(rand);
    const peopleAt = forkPlaces(rand);
    const loadAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.034);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [across, down] = [8.3, 4.96];
    const offY = 1.2 + (slideY - 0.5) * 2;
    const colors = look.brights;
    const hueOf = (k: number) => toned(look, colors[wrap(k + Math.floor(firstHue * 7), colors.length)], night ? 0.5 : single ? 0.4 : 0.46);
    const road = night ? toned(look, lerpColor(bg, pale, 0.2), 0.14) : lerpColor(ink, pale, single ? 0.66 : 0.6);
    const path = night ? lerpColor(road, pale, 0.16) : lerpColor(road, pale, 0.5);
    const hats: readonly Hat[] = ['cap', 'none', 'scarf', 'none', 'band', 'turban', 'beret', 'none'];

    const first = Math.floor((-halfY - offY) / down) - 1;
    const last = Math.ceil((halfY + 3.8 - offY) / down) + 1;
    for (let row = first; row <= last; row++) {
      const y = row * down + offY;
      const way = (wrap(row, 2) === 0) === wayRoll < 0.5 ? 1 : -1;
      // ── A hedge, then houses, light and quiet
      const hedge = night ? toned(look, lerpColor(bg, p.leaf, 0.6), 0.16) : light(look, p.leaf, 0.4);
      pen.form(hedge, (c) => {
        const start = Math.floor(-halfX / 0.7) * 0.7 - 0.7;
        c.moveTo(start, y - 2.6);
        for (let x = start, k = Math.round(start / 0.7); x < halfX + 0.7; x += 0.7, k++) c.quadraticCurveTo(x + 0.35, y - 4.16 + wrap(k * 3, 4) * 0.07, x + 0.7, y - 3.72);
        c.lineTo(halfX + 1.5, y - 2.6);
        c.closePath();
      }, 0.024);
      const wide = 3.5;
      const shift = slideX * across + wrap(row, 2) * 4.1;
      for (let k = Math.floor((-halfX - shift) / wide) - 1; shift + k * wide < halfX + wide; k++) {
        const [lift, roofRoll, doorRoll, windowRoll, neighbourRoll] = rolls(cellAt(row, k, 1), 5);
        const x = shift + k * wide;
        const hue = colors[wrap(k + row * 2 + Math.floor(firstHue * 7), colors.length)];
        const wall = night ? toned(look, lerpColor(bg, hue, 0.5), 0.22) : light(look, toned(look, hue, single ? 0.7 : 0.72), 0.52);
        const top = y - 2.98 - lift * 0.4;
        const roof = night ? toned(look, hue, 0.32) : light(look, toned(look, hue, 0.5), 0.3);
        pen.flat(wall, x, top, wide + 0.02, y - top);
        pen.form(roof, (c) => {
          c.moveTo(x - 0.08, top + 0.1);
          if (roofRoll < 0.4) {
            c.lineTo(x + 0.4, top - 0.56);
            c.lineTo(x + wide - 0.4, top - 0.56);
          } else if (roofRoll < 0.75) {
            for (const t of [0, 1, 2]) {
              c.lineTo(x + (t * wide) / 3, top - 0.24 * (t + 1) + 0.1);
              c.lineTo(x + ((t + 1) * wide) / 3, top - 0.24 * (t + 1) + 0.1);
            }
          } else c.quadraticCurveTo(x + wide / 2, top - 1.1, x + wide, top);
          c.lineTo(x + wide + 0.08, top + 0.1);
          c.closePath();
        });
        const pane = night ? toned(look, p.gold, 0.5) : lerpColor(wall, p.blue, 0.42);
        const frame = light(look, wall, 0.6);
        // An open door with light behind it
        const dx = x + (doorRoll < 0.5 ? 0.42 : wide - 1.22);
        pen.box(frame, dx - 0.08, y - 1.96, 0.96, 1.96, 0.02, 0.02);
        pen.flat(night ? toned(look, p.gold, 0.62) : light(look, p.gold, 0.4), dx, y - 1.88, 0.8, 1.88);
        const leaf = hueOf(k * 2 + row + 1);
        pen.poly(leaf, [[dx, y - 1.88], [dx - 0.42, y - 1.76], [dx - 0.42, y + 0.02], [dx, y - 0.02]]);
        pen.disc(p.gold, dx - 0.34, y - 0.9, 0.035);
        for (let j = 0; j < 4; j++) {
          const [wx, wy] = [x + (doorRoll < 0.5 ? 1.7 : 0.34) + (j % 2) * 0.86, y - 1.5 - Math.floor(j / 2) * 1.26];
          pen.box(frame, wx - 0.06, wy - 0.06, 0.72, 0.88, 0.02, 0.02);
          pen.flat(pane, wx, wy, 0.6, 0.76);
          if (Math.floor(windowRoll * 4) === j) { // Somebody watches
            const wear = outfitOf(look, peopleAt(row, k, 9), pane, ['none', 'none', 'scarf']);
            pen.clip((c) => c.rect(wx, wy, 0.6, 0.76), () => {
              pen.blob(wear.top, [[wx + 0.04, wy + 0.8], [wx + 0.1, wy + 0.52], [wx + 0.3, wy + 0.46], [wx + 0.5, wy + 0.52], [wx + 0.56, wy + 0.8]], 0.02);
              pen.at(wx + 0.3, wy + 0.31, 0.165, (head) => drawHead(head, wear, 'smile'), 0, neighbourRoll < 0.5);
            });
          } else pen.facet(withAlpha(pale, night ? 0.14 : 0.4), [wx + 0.2, wy], [wx + 0.36, wy], [wx + 0.14, wy + 0.76], [wx - 0, wy + 0.76], [wx, wy + 0.8]);
          pen.box(frame, wx - 0.1, wy + 0.76, 0.8, 0.1, 0.02, 0.02);
        }
      }
      // ── Road
      pen.flat(path, -halfX - 1, y - 0.12, halfX * 2 + 2, 0.24);
      pen.flat(road, -halfX - 1, y + 0.1, halfX * 2 + 2, 1.3);
      pen.line(deep(look, road, 0.3), 0.05, [-halfX - 1, y + 0.1], [halfX + 1, y + 0.1]);

      const home = (k: number, roll: number): Home => ({ p, look, roll, hue: (n) => hueOf(n + k) });
      const lane = slideX * across * 0.7 + wrap(row, 2) * 3.6;
      const front: (() => void)[] = [];
      for (let col = Math.floor((-halfX - lane) / across) - 1; lane + col * across < halfX + across; col++) {
        const [jitter, split, thing, crownRoll, hueRoll, comeRoll, more, third] = rolls(cellAt(row, col, 2), 8);
        const x = lane + (col + 0.5) * across + (jitter - 0.5) * 0.5;
        const dress = (k: number) => outfitOf(look, peopleAt(row, col, k), k > 4 ? path : road, hats);
        const color = Math.floor(hueRoll * 7);
        if (Math.abs(x) < halfX + 3.4) {
          pen.disc(withAlpha(ink, night ? 0.5 : 0.24), x, y + 0.14, 2.9, 0.14);
          pen.at(x, y + 0.16, 1, (own) => drawLorry(own, home(color, thing), { places: loadAt(row, col), sleeper: dress(8), dozes: wrap(col + row, 2) === 0, driver: dress(7), high: mix(0.9, 2.5, load), crowns: crownRoll < load * 1.15, split, first: wrap(Math.floor(thing * 7) + col, 7) / 7 }), 0, way < 0);
        }
        // Up to three errands for each lorry: one behind it and two in front of it
        const index = wrap(Math.floor(firstErrand * ERRANDS.length) + col * 2 + row * 5, ERRANDS.length);
        for (const k of [0, 1, 2]) {
          if ([more, comeRoll, third][k] > helpers * [1.12, 1, 0.84][k]) continue;
          const errand = k ? LONE[wrap(index + k * 2 + 1, LONE.length)] : ERRANDS[index];
          const at = [x + across / 2, x - way * (1.1 + comeRoll), x + way * (1.2 + third)][k];
          const base = y + [0.6, 0.84, 0.72][k];
          front.push(() => {
            pen.disc(withAlpha(ink, night ? 0.45 : 0.22), at, base, errand.wide * 0.42, 0.1);
            pen.at(at, base, 1, (own) => errand.draw(own, { home: home(k * 3 + index, thing), dress: (n) => dress(k * 3 + n) }), 0, (way > 0) === (k !== 1));
          });
        }
      }
      for (const draw of front) draw();
    }
    ctx.restore();
  },
};
