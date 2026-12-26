import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'rackSize', label: 'Rack Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'post', label: 'Post', min: 0.2, max: 1, step: 0.05, defaultValue: 0.85 },
  { type: 'slider', key: 'sorters', label: 'Sorters', min: 0.2, max: 1, step: 0.05, defaultValue: 0.9 },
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

interface Hall { p: Paints; look: Look; hue: (k: number) => string; roll: number; roll2: number }

// ── Post ─────────

/** Drawn pictures for stamps, in a square of one unit around the middle */
const STAMPS: readonly ((pen: Pen, hall: Hall) => void)[] = [
  (pen, { p }) => pen.poly(p.gold, Array.from({ length: 10 }, (_, i): Dot => [Math.cos(i * 0.628 - 1.57) * (i % 2 ? 0.2 : 0.42), Math.sin(i * 0.628 - 1.57) * (i % 2 ? 0.2 : 0.42)]), 0.03),
  (pen, { p }) => {
    pen.blob(p.blue, [[-0.4, 0], [-0.1, -0.24], [0.24, 0], [-0.1, 0.24]], 0.03);
    pen.poly(p.blue, [[0.18, 0], [0.42, -0.2], [0.42, 0.2]], 0.03);
  },
  (pen, { p, look }) => {
    pen.poly(p.red, [[-0.4, 0.12], [0.4, 0.12], [0.26, 0.34], [-0.26, 0.34]], 0.03);
    pen.poly(look.pale, [[-0.02, -0.4], [-0.02, 0.06], [-0.34, 0.06]], 0.03);
    pen.poly(look.pale, [[0.05, -0.3], [0.05, 0.06], [0.28, 0.06]], 0.03);
  },
  (pen, { p }) => {
    pen.line(p.leaf, 0.08, [0, 0.42], [0, 0]);
    pen.blob(p.red, [[-0.24, -0.34], [-0.1, -0.16], [0, -0.38], [0.1, -0.16], [0.24, -0.34], [0.18, 0.08], [-0.18, 0.08]], 0.03);
  },
  (pen, { p }) => heart(pen, p.red, 0, 0.02, 0.4),
  (pen, { p, look }) => {
    pen.poly(p.stone, [[-0.44, 0.34], [-0.06, -0.36], [0.16, 0.0], [0.24, -0.12], [0.46, 0.34]], 0.03);
    pen.facet(look.pale, [-0.16, -0.16], [-0.06, -0.36], [0.04, -0.18], [-0.05, -0.1]);
  },
];

function heart(pen: Pen, color: string, x: number, y: number, r: number) {
  pen.form(color, (c) => {
    c.moveTo(x, y + r * 0.95);
    c.bezierCurveTo(x - r * 1.7, y - r * 0.2, x - r * 0.7, y - r * 1.3, x, y - r * 0.4);
    c.bezierCurveTo(x + r * 0.7, y - r * 1.3, x + r * 1.7, y - r * 0.2, x, y + r * 0.95);
  }, 0.026);
}

const stamp = (pen: Pen, hall: Hall, x: number, y: number, size: number, kind: number) => pen.at(x, y, size, (own) => {
  const { ctx, look } = own;
  own.box(look.pale, -0.5, -0.6, 1, 1.2, 0, 0.05);
  if (own.pixel > 12) {
    ctx.fillStyle = deep(look, look.pale, 0.34);
    for (let k = 0; k < 5; k++) for (const [sx, sy] of [[-0.4 + k * 0.2, -0.6], [-0.4 + k * 0.2, 0.6], [-0.5, -0.48 + k * 0.24], [0.5, -0.48 + k * 0.24]]) {
      ctx.beginPath();
      ctx.arc(sx, sy, 0.05, 0, TAU);
      ctx.fill();
    }
  }
  own.flat(light(look, hall.hue(kind), 0.62), -0.38, -0.47, 0.76, 0.94);
  STAMPS[wrap(kind, STAMPS.length)](own, hall);
});

type Border = 'slant' | 'band' | 'flap' | 'dots' | 'zigzag' | 'plain';

const BORDERS: readonly Border[] = ['slant', 'flap', 'band', 'zigzag', 'slant', 'dots', 'plain', 'flap'];

/** An envelope with its lower left corner at 0, 0 */
function envelope(pen: Pen, hall: Hall, w: number, h: number, seed: number, rim = 0.026) {
  const { look, p } = hall;
  const n = Math.floor(seed * 997);
  const border = BORDERS[wrap(n, BORDERS.length)];
  const [ink, second] = [hall.hue(n), hall.hue(n + 3)];
  const paper = [look.pale, light(look, hall.hue(n + 1), 0.72), light(look, p.wood, 0.66)][wrap(n >> 2, 3)];
  pen.box(paper, 0, -h, w, h, 0.015, rim);
  if (pen.pixel * h < 7) {
    pen.flat(ink, 0, -h, w, h * 0.2);
    return;
  }
  const edge = Math.min(w, h) * 0.15;
  if (border === 'slant') pen.clip((c) => {
    c.rect(0, -h, w, h);
    c.rect(w - edge, -h + edge, -(w - edge * 2), h - edge * 2);
  }, () => {
    const step = edge * 1.5;
    for (let i = -Math.ceil(h / step); i * step < w; i++) pen.facet(wrap(i, 2) ? ink : second, [i * step, 0], [i * step + step * 0.6, 0], [i * step + step * 0.6 + h * 0.7, -h], [i * step + h * 0.7, -h]);
  });
  else if (border === 'flap') {
    pen.facet(ink, [0, -h], [w, -h], [w / 2, -h * 0.4]);
    pen.line(deep(look, ink, 0.3), 0.02, [0, -h], [w / 2, -h * 0.4]);
    pen.line(deep(look, ink, 0.3), 0.02, [w, -h], [w / 2, -h * 0.4]);
    pen.ball(p.red, w / 2, -h * 0.44, Math.min(0.075, h * 0.13), undefined, 0, 0.018);
    return;
  } else if (border === 'band') {
    pen.flat(ink, 0, -h * 0.26, w, h * 0.26);
    pen.flat(second, 0, -h * 0.36, w, h * 0.06);
  } else if (border === 'zigzag') for (let i = 0; i < 7; i++) pen.facet(ink, [(i / 7) * w, 0], [((i + 0.5) / 7) * w, -h * 0.24], [((i + 1) / 7) * w, 0]);
  else if (border === 'dots') for (let i = 0; i < 6; i++) for (const y of [edge * 0.7, h - edge * 0.7]) pen.disc(ink, ((i + 0.5) / 6) * w, -y, edge * 0.36);
  const s = Math.min(w * 0.24, h * 0.36);
  stamp(pen, hall, w - edge - s * 0.62, -h + edge + s * 0.7, s, n);
  for (const k of [0, 1]) pen.line(withAlpha(look.ink, 0.62), 0.03, [w * 0.2, -h * (0.52 - k * 0.14)], [w * (0.56 - k * 0.12), -h * (0.52 - k * 0.14)]);
}

function parcel(pen: Pen, hall: Hall, w: number, h: number, seed: number) {
  const { p, look } = hall;
  const n = Math.floor(seed * 991);
  const card = n % 3 ? light(look, p.wood, 0.36) : light(look, hall.hue(n), 0.2);
  pen.box(card, -w / 2, -h, w, h, 0.02);
  if (!(n % 3)) for (let i = 0; i < 3; i++) for (let j = 0; j < 2; j++) pen.disc(look.pale, -w * 0.32 + i * w * 0.32, -h * (0.26 + j * 0.46), 0.03);
  const string = n % 2 ? p.red : look.pale;
  pen.line(string, 0.045, [0, -h], [0, 0]);
  pen.line(string, 0.045, [-w / 2, -h * 0.5], [w / 2, -h * 0.5]);
  for (const side of [-1, 1]) pen.ball(string, side * 0.08, -h - 0.05, 0.075, 0.045, side * -0.4, 0.02);
}

// ── What lies in a hole: 1.2 wide around x = 0, one unit high, floor at y = 0 ─────────

type Hole = (pen: Pen, hall: Hall) => void;

const leaning = (pen: Pen, hall: Hall, count: number, from = -0.56) => { // Letters on edge, side by side
  for (let k = 0; k < count; k++) {
    const h = 0.58 + wrap(hall.roll * 7 + k * 0.37, 1) * 0.28;
    pen.at(from + k * (1.0 / count), 0, 1, (own) => envelope(own, hall, 0.66, h, wrap(hall.roll * 3.7 + k * 0.271, 1)), -0.05 + wrap(hall.roll2 * 5 + k * 0.41, 1) * 0.16);
  }
};

const flatPile = (pen: Pen, hall: Hall, count: number) => {
  const { look, p } = hall;
  for (let k = 0; k < count; k++) {
    const x = (wrap(hall.roll * 9 + k * 0.43, 1) - 0.5) * 0.14;
    const color = [look.pale, hall.hue(k), light(look, p.wood, 0.5), light(look, hall.hue(k + 2), 0.5)][wrap(k + Math.floor(hall.roll * 4), 4)];
    pen.box(color, -0.5 + x, -0.115 * (k + 1), 1.0, 0.105, 0.02, 0.024);
    if (k % 2) for (let i = 0; i < 5; i++) pen.facet(hall.hue(k + i), [-0.42 + x + i * 0.18, -0.115 * k - 0.01], [-0.35 + x + i * 0.18, -0.115 * k - 0.01], [-0.31 + x + i * 0.18, -0.115 * (k + 1)], [-0.38 + x + i * 0.18, -0.115 * (k + 1)]);
  }
  pen.line(p.red, 0.05, [0.02, 0], [0.02, -0.115 * count - 0.01]);
};

const FULL_HOLES: readonly Hole[] = [
  (pen, hall) => leaning(pen, hall, 4),
  (pen, hall) => flatPile(pen, hall, 6),
  (pen, hall) => pen.at(-0.52, 0, 1, (own) => envelope(own, hall, 1.04, 0.74, hall.roll)),
  (pen, hall) => {
    parcel(pen, hall, 0.86, 0.5, hall.roll);
    pen.at(0.06, -0.5, 1, (own) => parcel(own, hall, 0.5, 0.3, hall.roll2));
  },
  (pen, hall) => {
    leaning(pen, hall, 2, -0.1);
    pen.at(-0.3, 0, 1, (own) => parcel(own, hall, 0.44, 0.72, hall.roll2));
  },
  (pen, hall) => leaning(pen, hall, 5, -0.58),
  (pen, hall) => { // Rolls
    const { look } = hall;
    for (const [k, [x, y]] of [[-0.36, -0.17], [0, -0.17], [0.36, -0.17], [-0.18, -0.47], [0.18, -0.47]].entries()) {
      pen.ball(light(look, hall.hue(k), 0.3), x, y, 0.17);
      pen.arc(hall.hue(k), 0.045, x, y, 0.1, 0, TAU);
      pen.disc(deep(look, hall.hue(k), 0.4), x, y, 0.045);
    }
  },
];

const RARE_HOLES: readonly Hole[] = [
  (pen, hall) => { // An actual pigeon
    for (const [k, x] of [-0.5, 0.2].entries()) pen.at(x, 0, 1, (own) => envelope(own, hall, 0.5, 0.2, wrap(hall.roll + k * 0.3, 1)), 0.05);
    pen.at(-0.04, -0.14, 0.9, (own) => birdOf(own, 'pigeon', hall.p, 'calm'));
  },
  (pen, hall) => { // This one smells of cake
    const { p, look } = hall;
    pen.at(-0.5, 0, 1, (own) => envelope(own, { ...hall, hue: () => p.pink }, 1.0, 0.5, 0.0021));
    pen.poly(light(look, p.gold, 0.5), [[-0.2, -0.5], [0.24, -0.5], [0.24, -0.66], [-0.2, -0.72]]);
    pen.box(p.pink, -0.2, -0.78, 0.44, 0.1, 0.04);
    pen.ball(p.red, 0.0, -0.82, 0.06);
    for (const x of [-0.42, 0.42]) pen.curve(p.red, 0.04, [[x, -0.6], [x + 0.06, -0.7], [x - 0.02, -0.8], [x + 0.05, -0.92]]);
  },
  (pen, hall) => { // Still damp from the sea
    const { p, look } = hall;
    const water = light(look, p.blue, 0.3);
    pen.at(-0.5, -0.12, 1, (own) => {
      own.box(light(look, p.blue, 0.72), 0, -0.6, 1.0, 0.6, 0.04);
      for (const y of [-0.16, -0.3]) own.curve(p.blue, 0.045, Array.from({ length: 9 }, (_, i): Dot => [0.06 + i * 0.075, y + (i % 2 ? 0.035 : -0.035)]));
      stamp(own, hall, 0.8, -0.4, 0.24, 2);
    }, 0.04);
    for (const [x, y] of [[-0.36, 0.02], [0.02, 0.06], [0.36, 0.03], [-0.2, 0.16], [0.2, 0.2]]) pen.ball(water, x, y - 0.06, 0.035, 0.055, 0, 0.014);
    pen.poly(p.red, Array.from({ length: 10 }, (_, i): Dot => [-0.3 + Math.cos(i * 0.628) * (i % 2 ? 0.07 : 0.17), -0.72 + Math.sin(i * 0.628) * (i % 2 ? 0.07 : 0.17)]));
    pen.blob(p.leaf, [[0.1, -0.78], [0.18, -0.6], [0.12, -0.42], [0.24, -0.3], [0.28, -0.5], [0.22, -0.66], [0.26, -0.8]]);
  },
  (pen, hall) => { // A love letter in the wrong hole, between the bills
    const { p, look } = hall;
    for (const x of [-0.56, 0.24]) pen.at(x, 0, 1, (own) => {
      own.box(light(look, p.stone, 0.5), 0, -0.6, 0.32, 0.6, 0.01);
      for (let k = 0; k < 4; k++) own.line(p.stone, 0.03, [0.06, -0.5 + k * 0.12], [0.26, -0.5 + k * 0.12]);
    }, x < 0 ? 0.03 : -0.03);
    pen.at(-0.36, -0.12, 1, (own) => {
      own.box(p.pink, 0, -0.52, 0.72, 0.52, 0.02);
      own.line(deep(look, p.pink, 0.3), 0.025, [0, -0.52], [0.36, -0.24]);
      own.line(deep(look, p.pink, 0.3), 0.025, [0.72, -0.52], [0.36, -0.24]);
      heart(own, p.red, 0.36, -0.24, 0.13);
    }, -0.12);
    heart(pen, p.red, 0.38, -0.84, 0.07);
    heart(pen, p.red, -0.32, -0.86, 0.05);
  },
  (pen, hall) => { // Night cat of the post
    const { p, look } = hall;
    flatPile(pen, hall, 2);
    pen.at(0, -0.22, 0.84, (own) => drawCat(own, light(look, p.gold, 0.2), p.dark, 'sleep'));
  },
  (pen, hall) => { // Something looks out of a parcel
    const { p, look } = hall;
    pen.disc(p.dark, 0, -0.56, 0.3, 0.2);
    for (const x of [-0.1, 0.1]) {
      pen.ball(look.pale, x, -0.62, 0.075);
      pen.disc(p.dark, x + 0.02, -0.62, 0.035);
    }
    pen.box(light(look, p.wood, 0.36), -0.42, -0.52, 0.84, 0.52, 0.02);
    for (const side of [-1, 1]) pen.poly(light(look, p.wood, 0.5), [[side * 0.42, -0.52], [side * 0.58, -0.64], [side * 0.4, -0.44]], 0.024);
    for (const x of [-0.2, 0.06]) pen.disc(p.dark, x + 0.06, -0.24, 0.035);
  },
];

// ── People, dog and things in front ─────────

interface Crew { hall: Hall; dress: (k: number) => Outfit; reach: number }

const TALL = 1.9;

const standing = (hands: Pose['hands'], more: Partial<Pose> = {}): Pose => ({ hip: [0, -0.45], neck: [0.02, -0.77], hands, feet: [[-0.1, 0], [0.1, 0]], ...more });

const postman = (wear: Outfit, { p, look }: Hall): Outfit => ({ ...wear, cap: wear.cap === 'none' ? 'cap' : wear.cap, hat: p.blue, trim: p.gold, top: distinct(wear.skin, [p.blue, near(look, 215, 0.4)], 60), striped: false });

const flying = (pen: Pen, hall: Hall, points: readonly (readonly [x: number, y: number, turn: number])[], size = 0.5) => points.forEach(([x, y, turn], k) => pen.at(x, y, 1, (own) => own.at(-size / 2, size * 0.33, 1, (letter) => envelope(letter, hall, size, size * 0.66, wrap(hall.roll * 5 + k * 0.317, 1), 0.03)), turn));

const ladder = (pen: Pen, { p, look }: Hall, high: number) => {
  const wood = light(look, p.wood, 0.4);
  for (const x of [-0.28, 0.28]) pen.box(wood, x - 0.045, -high, 0.09, high, 0.02);
  for (let y = 0.24; y < high; y += 0.34) pen.box(wood, -0.28, -y - 0.04, 0.56, 0.07, 0.02);
};

const sack = (pen: Pen, hall: Hall, x: number, size: number, open: boolean) => pen.at(x, 0, size, (own) => {
  const cloth = light(hall.look, hall.p.wood, 0.5);
  if (open) for (const [k, dx] of [-0.3, 0.02].entries()) own.at(dx, -0.78, 1, (letter) => envelope(letter, hall, 0.4, 0.36, wrap(hall.roll * 3 + k * 0.4, 1)), (k - 0.5) * 0.4);
  own.blob(cloth, [[-0.42, 0], [-0.5, -0.4], [-0.32, -0.76], [0, -0.82], [0.32, -0.76], [0.5, -0.4], [0.42, 0]]);
  if (open) own.ball(deep(hall.look, cloth, 0.2), 0, -0.79, 0.32, 0.07);
  else own.blob(cloth, [[-0.14, -0.78], [-0.24, -1.0], [0, -0.94], [0.24, -1.0], [0.14, -0.78]]);
  own.line(hall.p.red, 0.06, [-0.3, -0.72], [0.3, -0.72]);
});

interface Turn { wide: number; draw: (pen: Pen, crew: Crew) => void }

const TURNS: readonly Turn[] = [
  { wide: 2.4, draw: (pen, crew) => { // Throws over the shoulder, without looking
    const { hall } = crew;
    pen.at(0, 0, TALL, (own) => drawPerson(own, postman(crew.dress(0), hall), standing([[-0.26, -0.92], [0.2, -0.62]], { arms: [-1, 1], neck: [0.04, -0.77], mood: 'smile', nod: 0.05 })));
    flying(pen, hall, [[-0.74, -2.06, -0.5], [-1.12, -2.54, -0.9], [-1.62, -2.78, -1.3], [-2.16, -2.74, -1.7]]);
    pen.at(0.44, -1.14, 1, (own) => envelope(own, hall, 0.4, 0.28, hall.roll));
  } },
  { wide: 1.6, draw: (pen, crew) => { // Up on the ladder
    const { hall, reach } = crew;
    ladder(pen, hall, reach + 1.7);
    pen.at(-0.06, -reach + 0.1, TALL * 0.94, (own) => drawPerson(own, postman(crew.dress(0), hall), standing([[0.12, -0.66], [0.32, -0.92]], { feet: [[-0.08, 0], [0.1, -0.18]], legs: [1, 1], mood: 'smile' }), (q) => q.at(0.28, -0.84, 0.54, (letter) => envelope(letter, hall, 0.46, 0.32, hall.roll2))));
  } },
  { wide: 1.8, draw: (pen, crew) => { // Reads what the address does not say
    const { hall } = crew;
    const { p } = hall;
    for (const x of [-0.26, 0.2]) pen.line(p.wood, 0.07, [x, 0], [x * 0.8, -0.6]);
    pen.box(p.red, -0.36, -0.7, 0.68, 0.12, 0.04);
    pen.at(-0.04, -0.7 + 0.3 * TALL, TALL, (own) => drawPerson(own, postman(crew.dress(0), hall), { hip: [0, -0.34], neck: [0.05, -0.65], hands: [[0.24, -0.68], [0.27, -0.64]], feet: [[0.22, -0.06], [0.28, -0.02]], legs: [-1, -1], mood: 'wow' }, (q) => q.at(0.24, -0.6, 0.6, (letter) => envelope(letter, hall, 0.46, 0.34, hall.roll), 0.1)));
  } },
  { wide: 2.2, draw: (pen, crew) => { // The dog has a round of its own
    const { hall } = crew;
    const { p, look } = hall;
    pen.at(-0.1, 0, 1.36, (own) => {
      drawDog(own, light(look, p.wood, 0.34), p.dark, p.red);
      own.box(p.blue, -0.3, -0.52, 0.4, 0.3, 0.04);
      own.poly(p.blue, [[-0.31, -0.53], [0.11, -0.53], [0.07, -0.38], [-0.27, -0.38]], 0.024);
      own.disc(p.gold, -0.1, -0.4, 0.035);
      own.curve(p.blue, 0.05, [[-0.26, -0.52], [0.02, -0.7], [0.2, -0.46]]);
    });
    pen.at(0.96, -0.98, 1, (own) => envelope(own, hall, 0.38, 0.27, hall.roll), 0.1);
  } },
  { wide: 2.6, draw: (pen, crew) => { // One throws, the other one catches
    const { hall } = crew;
    pen.at(-0.94, 0, TALL, (own) => drawPerson(own, postman(crew.dress(0), hall), standing([[-0.1, -0.56], [0.28, -0.98]], { neck: [0.06, -0.76], feet: [[-0.16, 0], [0.12, 0]], mood: 'sing' })));
    pen.at(1.0, 0, TALL * 0.92, (own) => drawPerson(own, postman(crew.dress(1), hall), standing([[0.24, -0.98], [0.3, -0.86]], { neck: [-0.03, -0.77], mood: 'wow', nod: -0.2 })), 0, true);
    flying(pen, hall, [[-0.2, -2.24, -0.2], [0.18, -2.44, 0.1], [0.5, -2.16, 0.5]], 0.44);
  } },
  { wide: 2.0, draw: (pen, crew) => { // A sack too heavy for one
    const { hall } = crew;
    pen.at(0.32, 0, TALL, (own) => drawPerson(own, postman(crew.dress(0), hall), { hip: [0.02, -0.42], neck: [0.16, -0.7], hands: [[-0.04, -0.66], [0.02, -0.7]], feet: [[-0.14, 0], [0.2, 0]], legs: [-1, -1], mood: 'grim' }));
    pen.at(-0.16, -0.92, 1, (own) => sack(own, hall, 0, 0.94, false), 0.5);
    pen.ball(crew.dress(0).skin, 0.36, -1.33, 0.065);
  } },
  { wide: 1.8, draw: (pen, crew) => { // Juggles the small parcels
    const { hall } = crew;
    pen.at(0, 0, TALL, (own) => drawPerson(own, postman(crew.dress(0), hall), standing([[-0.24, -0.62], [0.27, -0.6]], { nod: -0.24, mood: 'smile', arms: [-1, 1] })));
    for (let k = 0; k < 5; k++) pen.at(Math.cos(Math.PI * (1 + k * 0.25)) * 0.74, -1.5 + Math.sin(Math.PI * (1 + k * 0.25)) * 0.86, 1, (own) => parcel(own, hall, 0.32, 0.26, wrap(hall.roll * 3 + k * 0.2, 1)), k * 0.5 - 1);
  } },
  { wide: 1.9, draw: (pen, crew) => { // The apprentice under a tower of parcels
    const { hall } = crew;
    pen.at(-0.2, 0, TALL * 0.8, (own) => drawPerson(own, postman(crew.dress(0), hall), standing([[0.22, -0.46], [0.26, -0.44]], { neck: [-0.05, -0.76], feet: [[-0.14, 0], [0.14, 0]], nod: -0.2, mood: 'blow' })));
    pen.at(0.3, -0.62, 1, (own) => {
      let y = 0;
      for (const [k, [w, h]] of [[0.8, 0.36], [0.56, 0.3], [0.68, 0.32], [0.36, 0.28]].entries()) {
        own.at((k % 2 ? 0.05 : -0.03), -y, 1, (box) => parcel(box, hall, w, h, wrap(hall.roll * 2 + k * 0.27, 1)), (k - 1.5) * 0.03);
        y += h + 0.04;
      }
    }, 0.05);
  } },
];

// scheme-mode: semantic
export const letterSortingRacks: PatternGenerator = {
  name: 'letter-sorting-racks',
  displayName: 'Letter Sorting Racks',
  description: 'The sorting hall of a small post office: pigeonholes full of letters, parcels and an actual pigeon, a letter that smells of cake, one still damp from the sea, sorters who throw with style, a dog with a bag and a love letter in the wrong hole.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const rackSize = getParam(options, paramDefs, 'rackSize');
    const post = getParam(options, paramDefs, 'post');
    const sorters = getParam(options, paramDefs, 'sorters');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const p = paintsOf(look);
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.116, 20) * rackSize;
    const [slideX, slideY, firstHue, firstTurn, firstRare] = rolls(forkRand(rand), 5);
    const cellAt = forkPlaces(rand);
    const holeAt = forkPlaces(rand);
    const peopleAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.032);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const colors = look.brights;
    const hueOf = (k: number) => toned(look, colors[wrap(k + Math.floor(firstHue * 7), colors.length)], night ? 0.52 : single ? 0.42 : 0.48);
    const hallOf = (roll: number, roll2: number, shift: number): Hall => ({ p, look, roll, roll2, hue: (k) => hueOf(k + shift) });
    const [rackWide, down] = [4.6, 5.3];
    const offY = (slideY - 0.5) * down + 1.6;
    const shade = withAlpha(ink, night ? 0.5 : 0.3);

    const first = Math.floor((-halfY - offY) / down) - 1;
    const last = Math.ceil((halfY + 5 - offY) / down) + 1;
    for (let row = first; row <= last; row++) {
      const floor = row * down + offY;
      const top = floor - down + 0.55;
      const shift = slideX * rackWide + wrap(row, 2) * 2.1;
      const wood = night ? toned(look, lerpColor(bg, p.wood, 0.7), 0.24) : light(look, p.wood, 0.3);
      const front: (() => void)[] = [];
      const boards = night ? toned(look, lerpColor(bg, hueOf(row), 0.4), 0.2) : light(look, hueOf(row * 2 + 1), 0.6);
      pen.flat(deep(look, wood, 0.34), -halfX - 1, top - 0.1, halfX * 2 + 2, down);
      pen.flat(boards, -halfX - 1, floor - 0.02, halfX * 2 + 2, 0.62);
      for (let i = Math.floor(-halfX / 0.9) - 1; i * 0.9 < halfX + 1; i++) pen.line(deep(look, boards, 0.2), 0.03, [i * 0.9 + wrap(row, 2) * 0.4, floor], [i * 0.9 + wrap(row, 2) * 0.4 - 0.2, floor + 0.6]);
      for (let col = Math.floor((-halfX - shift) / rackWide) - 1; shift + col * rackWide < halfX + rackWide; col++) {
        const [style, turnRoll, wayRoll, place, lampRoll, sackRoll, rareRoll, reachRoll] = rolls(cellAt(row, col), 8);
        const x = shift + col * rackWide;
        // Two depths: a rack that stands forward is larger and paints a shadow on the one behind it
        const forward = wrap(col, 2) === 0;
        const w = rackWide + (forward ? 0.16 : 0);
        const left = x - w / 2;
        const count = [4, 3, 5][Math.floor(style * 3)];
        const levels = [4, 3, 5][Math.floor(style * 3)];
        const roof = top + (forward ? 0.0 : 0.3);
        const high = floor - roof - 0.42;
        const [cw, ch] = [(w - 0.24) / count, (high - 0.3) / levels];
        const paint = forward ? toned(look, hueOf(col + row * 2 + 1), night ? 0.32 : 0.5) : wood;
        if (left > halfX + 0.4 || left + w < -halfX - 0.4) { /* outside, but the crew may still reach in */ } else {
          const inner = night ? toned(look, paint, 0.08) : deep(look, paint, 0.52);
          pen.box(paint, left, roof, w, floor - roof, 0.03);
          pen.box(light(look, paint, 0.26), left - 0.08, roof - 0.1, w + 0.16, 0.24, 0.04);
          for (let j = 0; j < levels; j++) for (let i = 0; i < count; i++) {
            const [hx, hy] = [left + 0.12 + i * cw, roof + 0.24 + j * ch];
            const [ww, wh] = [cw - 0.09, ch - 0.1];
            const [fill, kind, a, b] = rolls(holeAt(row, col, j, i), 4);
            if (hx > halfX || hx + ww < -halfX || hy > halfY + 0.2 || hy + wh < -halfY - 0.3) continue;
            pen.flat(inner, hx, hy, ww, wh);
            pen.facet(night ? light(look, inner, 0.08) : light(look, inner, 0.14), [hx, hy], [hx + 0.12, hy + 0.14], [hx + 0.12, hy + wh], [hx, hy + wh]);
            pen.facet(deep(look, inner, 0.4), [hx, hy], [hx + ww, hy], [hx + ww, hy + 0.12], [hx, hy + 0.12]);
            const rare = wrap(j * count + i + Math.floor(rareRoll * 7), 7) === 0;
            if (fill < post * 1.12) {
              const size = Math.min(ww / 1.2, wh / 1.0);
              ctx.save();
              ctx.beginPath();
              ctx.rect(hx - 0.02, hy, ww + 0.04, wh);
              ctx.clip();
              pen.at(hx + ww / 2, hy + wh, size, (own) => {
                const hall = hallOf(a, b, i + j * 3 + col);
                const spread = Math.min(1.5, ww / size / 1.2);
                if (rare) RARE_HOLES[wrap(Math.floor(firstRare * 6) + col * 2 + row * 3 + j * count + i, RARE_HOLES.length)](own, hall);
                else {
                  if (spread > 1.16) own.at(0.62, 0, 1, (more) => leaning(more, { ...hall, roll: b }, 2, -0.5));
                  own.at(spread > 1.16 ? -0.16 : 0, 0, 1, (more) => FULL_HOLES[Math.floor(kind * FULL_HOLES.length)](more, hall));
                }
              });
              ctx.restore();
            }
            // Lower lip with a picture instead of a name
            pen.flat(light(look, paint, 0.16), hx - 0.045, hy + wh, cw, 0.09);
            if (cw * unit > 34) pen.box([p.gold, pale, p.red][wrap(i + j, 3)], hx + ww / 2 - 0.09, hy + wh - 0.005, 0.18, 0.09, 0.02, 0.016);
          }
          for (let i = 1; i < count; i++) pen.line(light(look, paint, 0.16), 0.08, [left + 0.075 + i * cw, roof + 0.24], [left + 0.075 + i * cw, floor - 0.2]);
          pen.box(deep(look, paint, 0.14), left - 0.04, floor - 0.22, w + 0.08, 0.24, 0.02);
          if (!forward) for (const [sx, dir] of [[left, 1], [left + w, -1]] as const) pen.facet(shade, [sx, roof], [sx + dir * 0.22, roof + 0.2], [sx + dir * 0.22, floor], [sx, floor]);
        }
        front.push(() => {
          // Lamp
          if (lampRoll < 0.6) {
            const lx = x + rackWide / 2;
            pen.line(p.dark, 0.035, [lx, top - 0.6], [lx, top + 0.24]);
            pen.facet(withAlpha(light(look, p.gold, 0.4), night ? 0.22 : 0.26), [lx - 0.4, top + 0.62], [lx + 0.4, top + 0.62], [lx + 1.1, top + 2.3], [lx - 1.1, top + 2.3]);
            pen.form(p.leaf, (c) => {
              c.moveTo(lx - 0.5, top + 0.62);
              c.quadraticCurveTo(lx - 0.42, top + 0.2, lx, top + 0.18);
              c.quadraticCurveTo(lx + 0.42, top + 0.2, lx + 0.5, top + 0.62);
              c.closePath();
            });
            pen.ball(light(look, p.gold, 0.5), lx, top + 0.64, 0.14, 0.09);
          }
          const roll = wrap(turnRoll * 3 + 0.17, 1);
          const hall = hallOf(roll, sackRoll, col);
          const both = sorters * 0.7 > wrap(turnRoll * 5 + 0.31, 1);
          for (const k of [0, 1]) {
            if (k ? !both : turnRoll > sorters * 1.08) continue;
            const way = wayRoll < 0.5 === (k === 0) ? 1 : -1;
            const cx = x + (both ? (k ? 1.16 : -1.16) : 0) + (place - 0.5) * 0.6;
            const turn = TURNS[wrap(Math.floor(firstTurn * TURNS.length) + col * 3 + row * 2 + k * 4, TURNS.length)];
            pen.disc(shade, cx, floor + 0.32, turn.wide * 0.4, 0.1);
            pen.at(cx, floor + 0.32, 1, (own) => turn.draw(own, { hall, reach: 1.0 + reachRoll * 0.9, dress: (n) => outfitOf(look, peopleAt(row, col, n + k * 2), paint, ['none', 'none', 'cap', 'scarf', 'turban', 'none']) }), 0, way < 0);
          }
          if (sackRoll < post * 0.95) {
            const sx = x + rackWide / 2 + (sackRoll - 0.4) * 0.5;
            pen.disc(shade, sx, floor + 0.42, 0.56, 0.09);
            pen.at(sx, floor + 0.42, 1, (own) => sack(own, hall, 0, 0.92 + sackRoll * 0.2, wrap(sackRoll * 9, 1) < 0.7));
          }
          // A letter that nobody caught
          if (wrap(place * 7, 1) < post * 0.6) pen.at(x - 1.5 + place, floor + 0.44, 1, (own) => envelope(own, hall, 0.42, 0.14, turnRoll), -0.06);
        });
      }
      for (const draw of front) draw();
    }
    // Letters in the air, in arcs from one rack to the next
    const [stepX, stepY] = [6.4, down];
    for (let j = Math.floor((-halfY - offY) / stepY) - 1; j * stepY + offY < halfY + 4; j++) for (let i = Math.floor(-halfX / stepX) - 1; i * stepX < halfX + 2; i++) {
      const [dx, dy, wayRoll, here, hueRoll, bow] = rolls(cellAt(j, i, 8), 6);
      if (here > post * sorters * 1.1) continue;
      const [x, y] = [(i + dx * 0.6) * stepX + slideX * 3, j * stepY + offY - 2.4 - dy * 1.4];
      const way = wayRoll < 0.5 ? 1 : -1;
      const hall = hallOf(hueRoll, dy, i);
      const arc = Array.from({ length: 6 }, (_, k): readonly [number, number, number] => {
        const t = k / 5;
        return [way * (t * 3.3), -Math.sin(t * Math.PI * 0.86) * (0.9 + bow * 0.7), way * (-0.9 + t * 1.9)];
      });
      const spot = (k: number): Dot => [arc[k][0], arc[k][1]];
      pen.at(x, y, 1, (own) => {
        for (let k = 0; k < arc.length - 1; k++) own.line(withAlpha(night ? pale : ink, 0.4), 0.03, between(spot(k), spot(k + 1), 0.36), between(spot(k), spot(k + 1), 0.64));
        flying(own, hall, arc, 0.52);
      });
    }
    ctx.restore();
  },
};
