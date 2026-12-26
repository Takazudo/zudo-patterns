import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'windowSize', label: 'Window Size', min: 0.8, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'nightLife', label: 'Night Life', min: 0.1, max: 1, step: 0.05, defaultValue: 0.8 },
  { type: 'slider', key: 'city', label: 'City', min: 0.2, max: 1, step: 0.05, defaultValue: 0.7 },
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

// ── Rooms: 1.3 units wide around x = 0, the floor at y = 0, the ceiling at y = -1 ─────────

interface Office { p: Paints; look: Look; wear: readonly [Outfit, Outfit]; roll: number; hue: (k: number) => string }

type Night = (pen: Pen, office: Office) => void;

const BODY = 0.84;

const poseOf = (hands: Pose['hands'], more: Partial<Pose> = {}): Pose => ({ hip: [0, -0.45], neck: [0.01, -0.77], hands, feet: [[-0.09, 0], [0.09, 0]], ...more });

const sitting = (hands: Pose['hands'], more: Partial<Pose> = {}): Pose => ({ hip: [0, -0.3], neck: [0.03, -0.61], hands, feet: [[0.2, 0], [0.26, 0]], ...more });

const desk = (pen: Pen, color: string, x: number, w: number, high = 0.36) => {
  for (const side of [-1, 1]) pen.box(color, x + side * (w / 2 - 0.05) - 0.025, -high, 0.05, high, 0.01);
  pen.box(color, x - w / 2, -high - 0.05, w, 0.07, 0.015);
};

const chair = (pen: Pen, color: string, metal: string, x: number, way = 1) => {
  pen.line(metal, 0.04, [x, -0.06], [x, -0.24]);
  pen.line(metal, 0.04, [x - 0.12, -0.03], [x + 0.12, -0.03]);
  pen.box(color, x - 0.13, -0.28, 0.27, 0.07, 0.03);
  pen.box(color, x - way * 0.15 - 0.035, -0.62, 0.07, 0.34, 0.03);
};

const screenOn = (pen: Pen, { p, look }: Office, x: number, y: number, way = 1) => {
  pen.line(p.dark, 0.05, [x, y], [x, y - 0.1]);
  pen.box(p.dark, x - 0.17, y - 0.32, 0.34, 0.24, 0.02);
  pen.flat(light(look, p.blue, 0.4), x - 0.14, y - 0.29, 0.28, 0.18);
  pen.line(look.pale, 0.02, [x - 0.1 * way, y - 0.24], [x + 0.06 * way, y - 0.24]);
};

const deskLamp = (pen: Pen, { p }: Office, x: number, y: number, way = 1) => {
  pen.curve(p.red, 0.035, [[x, y], [x - way * 0.07, y - 0.14], [x + way * 0.04, y - 0.28]], false);
  pen.poly(p.red, [[x + way * 0.0, y - 0.34], [x + way * 0.12, y - 0.24], [x + way * 0.06, y - 0.18], [x - way * 0.06, y - 0.28]], 0.02);
};

const fern = (pen: Pen, { p, look }: Office, x: number, y: number, size: number, pot = p.red) => pen.at(x, y, size, (own) => {
  for (const [a, long] of [[-1.1, 0.42], [-0.55, 0.56], [0, 0.64], [0.55, 0.56], [1.1, 0.42]] as const) own.limb(a < 0 ? p.leaf : light(look, p.leaf, 0.16), [[0, -0.22], [Math.sin(a) * long * 0.6, -0.24 - Math.cos(a) * long * 0.66], [Math.sin(a) * long * 1.1, -0.2 - Math.cos(a) * long * 0.84]], [0.03, 0.1, 0.02]);
  own.poly(pot, [[-0.18, -0.26], [0.18, -0.26], [0.13, 0], [-0.13, 0]]);
});

const NIGHTS: readonly Night[] = [
  (pen, { p, wear }) => { // The cleaner dances with the broom
    pen.at(0.3, 0, 1, (own) => {
      own.box(p.blue, -0.13, -0.24, 0.26, 0.24, 0.02);
      own.arc(p.dark, 0.025, 0, -0.24, 0.13, Math.PI, TAU);
    });
    pen.at(-0.14, 0, BODY, (own) => drawPerson(own, { ...wear[0], cap: 'scarf', hat: p.red }, poseOf([[0.26, -0.86], [0.28, -0.56]], { neck: [-0.07, -0.76], feet: [[-0.1, 0], [0.24, -0.14]], legs: [-1, -1], mood: 'sing', nod: -0.24 }), (q) => {
      q.line(p.wood, 0.045, [0.24, -0.96], [0.34, -0.2]);
      q.poly(p.gold, [[0.27, -0.24], [0.41, -0.26], [0.5, -0.02], [0.24, 0.02]]);
    }));
    for (const [x, y] of [[0.42, -0.72], [-0.48, -0.82]]) note(pen, p.dark, x, y);
  },
  (pen, office) => { // The plant is boss
    const { p, look, wear } = office;
    chair(pen, p.dark, p.metal, 0.32, -1);
    fern(pen, office, 0.3, -0.27, 0.94, p.plum);
    pen.poly(p.red, [[0.27, -0.5], [0.33, -0.5], [0.35, -0.36], [0.3, -0.31], [0.25, -0.36]], 0.012);
    desk(pen, p.wood, 0.26, 0.62, 0.28);
    pen.at(-0.38, 0, BODY, (own) => drawPerson(own, wear[0], poseOf([[0.16, -0.58], [0.2, -0.6]], { neck: [0.06, -0.75], mood: 'grim' }), (q) => q.box(look.pale, 0.14, -0.72, 0.17, 0.2, 0.01, 0.016)));
  },
  (pen, { p, look, wear }) => { // A house of cards
    desk(pen, p.wood, 0.16, 0.8, 0.3);
    for (let j = 0; j < 4; j++) for (let i = 0; i < 4 - j; i++) {
      const [x, y] = [0.16 + (i - (3 - j) / 2) * 0.15, -0.35 - j * 0.14];
      for (const side of [-1, 1]) pen.poly(side < 0 === (j % 2 === 0) ? p.blue : look.pale, [[x + side * 0.075, y], [x + side * 0.045, y], [x - side * 0.015, y - 0.13], [x + side * 0.015, y - 0.13]], 0.012);
      if (i) pen.line(look.ink, 0.018, [x - 0.15, y - 0.135], [x, y - 0.135]);
    }
    pen.at(-0.42, 0, BODY, (own) => drawPerson(own, wear[0], poseOf([[0.24, -0.72], [0.4, -0.94]], { neck: [0.05, -0.76], mood: 'blow' }), (q) => q.poly(p.red, [[0.4, -0.98], [0.46, -1.06], [0.52, -1.0], [0.46, -0.92]], 0.014)));
  },
  (pen, { p, look, wear }) => { // Table tennis after hours
    desk(pen, p.leaf, 0, 0.76, 0.3);
    pen.box(look.pale, -0.02, -0.45, 0.04, 0.12, 0, 0.012);
    for (const [k, way] of [1, -1].entries()) pen.at(-way * 0.46, 0, BODY, (own) => drawPerson(own, wear[k], poseOf([[-0.12, -0.6], [0.24, k ? -0.78 : -0.5]], { neck: [0.07, -0.74], hip: [-0.02, -0.43], feet: [[-0.16, 0], [0.12, 0]], mood: k ? 'wow' : 'smile' }), (q) => q.ball(p.red, 0.32, k ? -0.86 : -0.52, 0.075, 0.09, 0.4)), 0, way < 0);
    pen.ball(look.pale, 0.06, -0.72, 0.035, 0.035, 0, 0.016);
    pen.curve(withAlpha(look.ink, 0.5), 0.014, [[-0.24, -0.5], [-0.1, -0.68], [0.02, -0.73]]);
  },
  (pen, office) => { // Asleep under the desk
    const { p, look, wear } = office;
    pen.box(light(look, p.blue, 0.6), -0.46, -0.13, 0.24, 0.12, 0.05);
    pen.at(-0.3, -0.16, 0.1, (own) => drawHead(own, { ...wear[0], cap: 'none' }, 'sleep'), -1.2);
    pen.blob(p.red, [[-0.2, -0.01], [-0.2, -0.16], [0, -0.22], [0.24, -0.17], [0.44, -0.15], [0.48, -0.01]]);
    pen.poly(wear[0].shoe, [[0.46, 0], [0.46, -0.16], [0.53, -0.16], [0.53, 0]], 0.02);
    desk(pen, p.wood, 0.02, 1.12, 0.36);
    screenOn(pen, office, 0.2, -0.4);
    deskLamp(pen, office, -0.38, -0.4);
    for (const [k, r] of [0.03, 0.045, 0.06].entries()) pen.ball(look.pale, -0.5 + k * 0.02, -0.3 - k * 0.14, r, r, 0, 0.014);
  },
  (pen, office) => { // The moth does the accounts
    const { p, look } = office;
    desk(pen, p.wood, 0.06, 1.0, 0.34);
    deskLamp(pen, office, 0.42, -0.38, -1);
    pen.at(-0.12, -0.36, 1, (moth) => {
      const wing = light(look, p.wood, 0.46);
      for (const side of [-1, 1]) {
        moth.blob(wing, [[side * 0.04, -0.34], [side * 0.36, -0.56], [side * 0.42, -0.3], [side * 0.24, -0.14], [side * 0.05, -0.12]]);
        moth.disc(p.red, side * 0.27, -0.38, 0.06);
        moth.disc(p.dark, side * 0.27, -0.38, 0.028);
        moth.curve(p.dark, 0.022, [[side * 0.04, -0.5], [side * 0.1, -0.6], [side * 0.18, -0.6]]);
      }
      moth.ball(p.wood, 0, -0.18, 0.08, 0.18);
      moth.ball(light(look, p.wood, 0.3), 0, -0.43, 0.1, 0.09);
      for (const side of [-1, 1]) moth.arc(p.dark, 0.022, side * 0.04, -0.44, 0.032, 0, TAU);
    });
    pen.box(p.dark, 0.14, -0.58, 0.24, 0.2, 0.01);
    for (const [k, y] of [-0.53, -0.48, -0.43].entries()) {
      pen.line(look.pale, 0.012, [0.16, y], [0.36, y]);
      for (const dx of [0, 0.05]) pen.disc(k % 2 ? p.gold : p.red, 0.2 + dx + k * 0.03, y, 0.022);
    }
    pen.box(look.pale, -0.48, -0.42, 0.3, 0.04, 0.01, 0.014);
  },
  (pen, office) => { // Headstand next to the screen
    const { p, wear, hue } = office;
    pen.box(hue(2), -0.5, -0.035, 0.7, 0.04, 0.02);
    pen.at(-0.16, -0.96, BODY * 1.06, (own) => drawPerson(own, { ...wear[0], cap: 'none', dress: 'trousers' }, { hip: [0, -0.45], neck: [0, -0.77], hands: [[-0.2, -1.04], [0.2, -1.04]], feet: [[-0.03, 0.02], [0.05, 0.02]], legs: [-1, 1], mood: 'sleep', arms: [1, -1] }), Math.PI);
    fern(pen, office, 0.42, 0, 0.9, p.blue);
  },
  (pen, office) => { // The copying machine knows only cats
    const { p, look, wear } = office;
    pen.box(light(look, p.stone, 0.5), -0.5, -0.46, 0.62, 0.46, 0.02);
    pen.box(light(look, p.stone, 0.7), -0.54, -0.52, 0.7, 0.08, 0.02);
    pen.box(p.dark, -0.42, -0.38, 0.2, 0.06, 0.01, 0);
    pen.at(-0.2, -0.52, 0.56, (cat) => drawCat(cat, p.dark, light(look, p.dark, 0.4), 'sleep'));
    for (const [k, [x, y, a]] of [[0.2, -0.3, 0.3], [0.32, -0.66, -0.4], [0.18, -0.06, 0.1]].entries()) pen.at(x, y, 1, (own) => {
      own.box(look.pale, -0.08, -0.07, 0.16, 0.13, 0.005, 0.014);
      own.poly(k === 1 ? p.red : p.dark, [[-0.045, 0.03], [-0.045, -0.05], [-0.015, -0.02], [0.015, -0.02], [0.045, -0.05], [0.045, 0.03]], 0);
    }, a);
    pen.at(0.48, 0, BODY, (own) => drawPerson(own, wear[0], poseOf([[0.2, -0.88], [-0.12, -0.96]], { mood: 'wow' })), 0, true);
  },
  (pen, { p, look, wear }) => { // Paper planes
    pen.at(-0.38, 0, BODY, (own) => drawPerson(own, wear[0], poseOf([[-0.2, -0.5], [0.24, -0.98]], { neck: [0.03, -0.77], feet: [[-0.14, 0], [0.12, 0]], mood: 'smile' })));
    for (const [x, y, a, s] of [[0.02, -0.84, -0.3, 1], [0.3, -0.66, 0.1, 0.8], [0.44, -0.34, 0.5, 0.9]] as const) pen.at(x, y, s, (own) => {
      own.poly(look.pale, [[-0.14, -0.05], [0.14, 0], [-0.1, 0.03]], 0.018);
      own.poly(deep(look, look.pale, 0.2), [[-0.1, 0.03], [0.14, 0], [-0.04, 0.09]], 0.018);
    }, a);
    pen.box(p.red, 0.2, -0.2, 0.22, 0.2, 0.02);
    for (const [x, y] of [[0.25, -0.24], [0.35, -0.23]]) pen.ball(look.pale, x, y, 0.06, 0.05, 0, 0.014);
  },
  (pen, { p, wear }) => { // Trumpet, now that nobody hears it
    pen.at(-0.2, 0, BODY, (own) => drawPerson(own, wear[0], poseOf([[0.24, -0.82], [0.32, -0.86]], { neck: [-0.05, -0.76], nod: -0.2, mood: 'blow' }), (q) => {
      q.line(p.gold, 0.05, [0.12, -0.87], [0.48, -0.96]);
      q.poly(p.gold, [[0.46, -0.98], [0.62, -1.08], [0.66, -0.9], [0.47, -0.93]]);
    }));
    note(pen, p.dark, 0.5, -0.6);
    note(pen, p.red, 0.3, -0.4);
  },
  (pen, office) => { // A jungle that needs water
    const { p, wear } = office;
    for (const [x, size, color] of [[-0.5, 1.1, p.red], [0.12, 0.76, p.blue], [0.48, 1.24, p.gold]] as const) fern(pen, office, x, 0, size, color);
    pen.at(-0.16, 0, BODY, (own) => drawPerson(own, wear[0], poseOf([[0.18, -0.56], [0.28, -0.64]]), (q) => {
      q.box(p.metal, 0.24, -0.72, 0.18, 0.16, 0.02);
      q.line(p.metal, 0.035, [0.42, -0.62], [0.54, -0.72]);
      for (const dx of [0, 0.05]) q.line(p.blue, 0.02, [0.56 + dx, -0.68], [0.58 + dx, -0.54]);
    }));
  },
  (pen, { p, look, wear, hue }) => { // A race on office chairs
    for (const [k, x] of [-0.26, 0.32].entries()) {
      chair(pen, hue(k + 1), p.metal, x);
      pen.at(x, 0, BODY * 0.96, (own) => drawPerson(own, { ...wear[k], dress: 'trousers' }, { hip: [0, -0.33], neck: [-0.09, -0.63], hands: [[0.2, -0.78], [-0.1, -0.88]], feet: [[0.36, -0.26], [0.4, -0.22]], legs: [-1, -1], mood: k ? 'wow' : 'sing' }));
    }
    for (const y of [-0.2, -0.36, -0.52]) pen.line(withAlpha(look.ink, 0.5), 0.02, [-0.64, y], [-0.48, y]);
  },
  (pen, office) => { // Noodles at midnight
    const { p, look, wear } = office;
    desk(pen, p.wood, 0.22, 0.8, 0.32);
    pen.at(-0.24, 0, BODY, (own) => {
      drawPerson(own, wear[0], sitting([[0.2, -0.46], [0.24, -0.6]], { mood: 'blow', neck: [0.05, -0.6] }), (q) => {
        for (const dx of [0, 0.03]) q.line(look.pale, 0.016, [0.22 + dx, -0.62], [0.24 + dx, -0.44]);
      });
    });
    chair(pen, p.plum, p.metal, -0.24);
    pen.poly(p.red, [[-0.1, -0.5], [0.12, -0.5], [0.07, -0.37], [-0.05, -0.37]], 0.02);
    screenOn(pen, office, 0.38, -0.36);
  },
  (pen, { p, wear }) => { // Looks at the moon instead of the numbers
    for (const dx of [-0.12, 0.02, 0.14]) pen.line(p.wood, 0.035, [0.16, -0.44], [0.16 + dx, 0]);
    pen.limb(p.blue, [[-0.02, -0.4], [0.2, -0.56], [0.44, -0.74]], [0.05, 0.075, 0.095]);
    pen.ball(p.gold, 0.45, -0.75, 0.05, 0.1, -0.68);
    pen.at(-0.32, 0, BODY, (own) => drawPerson(own, wear[0], poseOf([[0.2, -0.52], [0.26, -0.5]], { hip: [-0.06, -0.4], neck: [0.1, -0.64], feet: [[-0.14, 0], [0.06, 0]] })));
  },
  (pen, { p, wear, roll }) => { // Two dance where the meeting was
    for (const [k, way] of [1, -1].entries()) pen.at(-way * 0.15, 0, BODY, (own) => drawPerson(own, wear[k], poseOf([[0.2, -0.62], [0.3, -0.84]], { feet: k ? [[-0.12, 0], [0.12, -0.08]] : [[-0.16, -0.04], [0.06, 0]], mood: 'smile' })), k ? 0.04 : -0.04, way < 0);
    note(pen, roll < 0.5 ? p.red : p.dark, 0.48, -0.74);
    note(pen, p.dark, -0.5, -0.66);
  },
  (pen, { p, look, wear, hue }) => { // A hammock between two filing cabinets
    for (const x of [-0.54, 0.54]) {
      pen.box(p.metal, x - 0.1, -0.74, 0.2, 0.74, 0.02);
      for (const y of [-0.62, -0.4, -0.18]) pen.line(p.dark, 0.026, [x - 0.04, y], [x + 0.04, y]);
    }
    pen.at(-0.24, -0.42, 0.1, (own) => drawHead(own, { ...wear[0], cap: 'none' }, 'sleep'), -1);
    pen.form(hue(1), (c) => {
      c.moveTo(-0.44, -0.66);
      c.quadraticCurveTo(0, -0.1, 0.44, -0.66);
      c.quadraticCurveTo(0, 0.12, -0.44, -0.66);
    });
    pen.limb(wear[0].skin, [[-0.1, -0.28], [-0.04, -0.12]], [0.028, 0.026]);
    pen.box(look.pale, -0.12, -0.04, 0.2, 0.04, 0.01, 0.014);
  },
  (pen, { p, look, wear }) => { // Juggles the apples of the canteen
    pen.at(-0.04, 0, BODY, (own) => drawPerson(own, wear[0], poseOf([[-0.24, -0.62], [0.26, -0.6]], { nod: -0.24, mood: 'wow', arms: [-1, 1] })));
    for (let k = 0; k < 5; k++) pen.ball(k % 2 ? p.gold : p.red, Math.cos(Math.PI * (1.02 + k * 0.235)) * 0.36, -0.56 + Math.sin(Math.PI * (1.02 + k * 0.235)) * 0.34, 0.052);
    pen.disc(look.pale, 0.02, -0.92, 0.012);
  },
  (pen, office) => { // One really works
    const { p, wear, look } = office;
    chair(pen, p.red, p.metal, -0.24);
    pen.at(-0.24, 0, BODY, (own) => drawPerson(own, wear[0], sitting([[0.26, -0.46], [0.3, -0.44]], { mood: 'grim' })));
    desk(pen, p.wood, 0.24, 0.72, 0.32);
    screenOn(pen, office, 0.26, -0.36, -1);
    for (let k = 0; k < 5; k++) pen.box(k % 2 ? look.pale : light(look, p.gold, 0.5), 0.44, -0.42 - k * 0.055, 0.18, 0.05, 0.005, 0.014);
  },
  (pen, { p, look, wear }) => { // Paints a sun on the wall
    pen.ball(p.gold, 0.26, -0.56, 0.2);
    for (let k = 0; k < 9; k++) pen.line(p.gold, 0.04, [0.26 + Math.cos(k * 0.698) * 0.25, -0.56 + Math.sin(k * 0.698) * 0.25], [0.26 + Math.cos(k * 0.698) * 0.35, -0.56 + Math.sin(k * 0.698) * 0.35]);
    pen.at(-0.26, 0, BODY, (own) => drawPerson(own, wear[0], poseOf([[-0.1, -0.44], [0.3, -0.82]]), (q) => {
      q.line(p.wood, 0.03, [0.28, -0.8], [0.4, -0.88]);
      q.ball(p.red, 0.43, -0.9, 0.045);
    }));
    pen.box(look.pale, 0.02, -0.14, 0.18, 0.14, 0.02);
  },
  (pen, { p, look, wear }) => { // Chess against the vacuum cleaner
    desk(pen, p.wood, 0.02, 0.5, 0.3);
    for (const [k, x] of [-0.1, 0, 0.12].entries()) pen.poly(k % 2 ? look.pale : p.dark, [[x - 0.03, -0.35], [x + 0.03, -0.35], [x + 0.015, -0.46], [x - 0.015, -0.46]], 0.012);
    pen.at(-0.42, 0, BODY, (own) => drawPerson(own, wear[0], sitting([[0.12, -0.5], [0.16, -0.52]], { mood: 'grim', nod: 0.1 })));
    pen.box(p.dark, -0.5, -0.24, 0.2, 0.05, 0.02);
    pen.ball(p.red, 0.46, -0.16, 0.15, 0.15);
    pen.curve(p.metal, 0.05, [[0.42, -0.28], [0.38, -0.56], [0.22, -0.6], [0.16, -0.5]]);
    for (const x of [0.41, 0.51]) pen.disc(look.pale, x, -0.2, 0.034);
    for (const x of [0.4, 0.5]) pen.disc(p.dark, x, -0.2, 0.017);
  },
];

/** A lit room without people, for windows that are too small or too quiet */
const EMPTY: readonly Night[] = [
  (pen, office) => {
    desk(pen, office.p.wood, 0, 0.9, 0.36);
    screenOn(pen, office, 0.14, -0.4);
    deskLamp(pen, office, -0.3, -0.4);
  },
  (pen, office) => fern(pen, office, 0.24, 0, 1.2, office.hue(1)),
  (pen, { p, look }) => {
    for (const [k, x] of [-0.36, -0.12, 0.12].entries()) for (let j = 0; j < 3; j++) pen.box([p.red, p.blue, look.pale, p.leaf][(k * 2 + j) % 4], x, -0.24 - j * 0.26, 0.18, 0.2, 0.01, 0.02);
    for (let j = 0; j < 4; j++) pen.line(p.wood, 0.04, [-0.44, -0.02 - j * 0.26], [0.4, -0.02 - j * 0.26]);
  },
  (pen, { p }) => {
    pen.line(p.dark, 0.025, [0, -1.1], [0, -0.78]);
    pen.poly(p.red, [[-0.08, -0.8], [0.08, -0.8], [0.24, -0.6], [-0.24, -0.6]]);
  },
];

function note(pen: Pen, color: string, x: number, y: number) {
  pen.ball(color, x, y, 0.045, 0.035, -0.4, 0);
  pen.line(color, 0.02, [x + 0.038, y - 0.01], [x + 0.038, y - 0.17]);
  pen.line(color, 0.03, [x + 0.038, y - 0.17], [x + 0.11, y - 0.12]);
}

// ── The city ─────────

function crane(pen: Pen, p: Paints, look: Look, color: string, high: number) {
  const lattice = (x0: number, y0: number, x1: number, y1: number, w: number) => {
    const long = Math.hypot(x1 - x0, y1 - y0);
    const [ux, uy] = [(x1 - x0) / long, (y1 - y0) / long];
    const at = (t: number, side: number): Dot => [x0 + ux * t - uy * side, y0 + uy * t + ux * side];
    for (const side of [-w, w]) pen.line(color, 0.06, at(0, side), at(long, side));
    for (let t = 0, k = 0; t < long - 0.01; t += w * 2, k++) pen.line(color, 0.04, at(t, k % 2 ? w : -w), at(Math.min(long, t + w * 2), k % 2 ? -w : w));
  };
  lattice(0, 0, 0, -high, 0.13);
  lattice(-1.1, -high - 0.1, 2.9, -high - 0.1, 0.11);
  pen.line(color, 0.04, [0, -high - 0.8], [2.4, -high - 0.2]);
  pen.line(color, 0.04, [0, -high - 0.8], [-1.0, -high - 0.2]);
  lattice(0, -high - 0.1, 0, -high - 0.8, 0.08);
  pen.box(p.stone, -1.2, -high - 0.12, 0.5, 0.44, 0.03);
  pen.box(p.red, 0.14, -high + 0.02, 0.36, 0.36, 0.04);
  pen.flat(light(look, p.gold, 0.4), 0.24, -high + 0.08, 0.2, 0.16);
  // The crane has the moon on its hook
  pen.line(p.dark, 0.035, [2.2, -high], [2.2, -high + 0.62]);
  pen.at(1.84, -high + 1.08, 1, (moon) => {
    moon.form(light(look, p.gold, look.night ? 0.3 : 0.2), (c) => {
      c.arc(0, 0, 0.62, -1.2, 1.9);
      c.bezierCurveTo(0.34, 0.4, 0.42, -0.24, 0.22, -0.58);
      c.closePath();
    });
    moon.arc(p.dark, 0.03, 0.34, -0.02, 0.07, 0.2, Math.PI - 0.2);
  }, 0.3);
}

// scheme-mode: semantic
export const nightShiftWindows: PatternGenerator = {
  name: 'night-shift-windows',
  displayName: 'Night Shift Windows',
  description: 'Office houses at night make checks of light and dark windows: a cleaner dances with a broom, a plant is boss, somebody builds a house of cards, two play table tennis, one sleeps under a desk and a moth does the accounts.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const windowSize = getParam(options, paramDefs, 'windowSize');
    const nightLife = getParam(options, paramDefs, 'nightLife');
    const city = getParam(options, paramDefs, 'city');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const p = paintsOf(look);
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.104, 19);
    const [slideX, slideY, firstHue, firstScene, craneRoll] = rolls(forkRand(rand), 5);
    const cellAt = forkPlaces(rand);
    const roomAt = forkPlaces(rand);
    const peopleAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.03);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const colors = look.brights;
    const hueOf = (k: number) => colors[wrap(k + Math.floor(firstHue * 7), colors.length)];
    const [across, down] = [4.9, 7.5];
    const offY = (slideY - 0.5) * down;

    const dark = night ? toned(look, lerpColor(bg, p.blue, 0.4), 0.06) : deep(look, near(look, 230, 0.24), single ? 0.2 : 0.5);
    const lamps = [toned(look, p.gold, night ? 0.68 : 0.82), light(look, p.gold, night ? 0.5 : 0.6), light(look, toned(look, near(look, 15, 0.7), 0.76), 0.5)];
    const skies = [0, 1].map((k) => (night ? toned(look, lerpColor(bg, near(look, k ? 260 : 220, 0.4), 0.6), 0.14 + k * 0.05) : light(look, toned(look, near(look, k ? 350 : 215, 0.7), 0.72), 0.3)));

    const scene = Math.floor(firstScene * NIGHTS.length);
    /** One side of a house: a check of windows on a wall that may lean away. `slope` is the shear. */
    const face = (key: readonly [number, number, number], x: number, top: number, w: number, h: number, slope: number, cell: number, wall: string, tint: number) => {
      const count = Math.max(2, Math.round(w / cell));
      const [cw, ch] = [w / count, (w / count) * 0.84];
      ctx.save();
      ctx.translate(x, top);
      ctx.transform(1, slope, 0, 1, 0, 0);
      pen.flat(wall, 0, 0, w + 0.01, h);
      const rim = Math.min(0.09, cw * 0.075);
      const [ww, wh] = [cw - rim * 2, ch - rim * 2];
      const px = unit * (wh / 1.02);
      for (let j = 0; j * ch < h; j++) for (let i = 0; i < count; i++) {
        const [state, roll, wearRoll, wayRoll, blindRoll, pickRoll] = rolls(roomAt(...key, j, i), 6);
        const [wx, wy] = [i * cw + rim, 0.16 + j * ch + rim];
        const [gx, gy] = [x + wx + ww / 2, top + wy + wh / 2 + slope * (wx + ww / 2)];
        if (Math.abs(gx) > halfX + cw || Math.abs(gy) > halfY + ch) continue;
        const lit = wrap(i + j, 2) === 0;
        if (!lit) {
          pen.flat(state < 0.5 ? dark : light(look, dark, 0.06), wx, wy, ww, wh);
          pen.facet(withAlpha(pale, night ? 0.08 : 0.12), [wx + ww * 0.55, wy], [wx + ww * 0.8, wy], [wx + ww * 0.4, wy + wh], [wx + ww * 0.15, wy + wh]);
          if (state > 0.95 && px > 20) for (const dx of [-0.05, 0.05]) pen.disc(lamps[0], wx + ww * 0.7 + dx * ww, wy + wh * 0.8, ww * 0.022, ww * 0.03);
          continue;
        }
        const busy = pickRoll < nightLife * 1.08;
        const bulb = lamps[wrap(tint + (roll < 0.2 ? 1 : 0), lamps.length)];
        const lamp = busy ? bulb : lerpColor(bulb, dark, px > 15 ? 0.1 : 0.26); // Only the light was left on
        pen.flat(lamp, wx, wy, ww, wh);
        const blind = blindRoll < 0.2;
        const lively = cw > 0.78 && px > 15 && busy && !blind;
        if (px > 11 && !blind) {
          ctx.save();
          ctx.beginPath();
          ctx.rect(wx, wy, ww, wh);
          ctx.clip();
          pen.flat(deep(look, lamp, 0.12), wx, wy + wh * 0.93, ww, wh * 0.08);
          pen.at(wx + ww / 2, wy + wh * 0.96, wh / 1.02, (room) => {
            const base = peopleAt(...key, j * 40 + i);
            const wear = [outfitOf(look, base, lamp, ['none', 'none', 'cap', 'scarf', 'none', 'band', 'turban']), outfitOf(look, base, lamp, ['none', 'beret', 'none'])] as const;
            const office: Office = { p, look, wear, roll, hue: (k) => toned(look, hueOf(k + i + j), night ? 0.5 : 0.44) };
            if (lively) NIGHTS[wrap(scene + key[1] * 9 + key[0] * 3 + (j * Math.ceil(count / 2) + Math.floor(i / 2)) * 7, NIGHTS.length)](room, office);
            else EMPTY[Math.floor(wearRoll * EMPTY.length)](room, office);
          }, 0, wayRoll < 0.5);
          ctx.restore();
        }
        if (blind) {
          const drop = roll < 0.5 ? 1 : 0.62;
          const lines = Math.max(4, Math.min(9, Math.round(wh * unit / 5)));
          for (let k = 0; k < lines * drop; k++) pen.flat(lerpColor(lamp, tint % 2 ? p.red : dark, single ? 0.55 : 0.6), wx, wy + (k / lines) * wh, ww, (wh / lines) * 0.5);
        }
      }
      if (cw > 0.7) for (let j = 1; j * ch < h; j++) pen.line(deep(look, wall, 0.24), 0.03, [0, 0.16 + j * ch], [w, 0.16 + j * ch]);
      ctx.restore();
    };

    const first = Math.floor((-halfY - offY) / down) - 1;
    const last = Math.ceil((halfY + 10 - offY) / down) + 1;
    pen.flat(skies[0], -halfX - 1, -halfY - 1, halfX * 2 + 2, halfY * 2 + 2);
    for (let row = first; row <= last; row++) {
      const base = row * down + offY;
      const shift = slideX * across + wrap(row, 2) * across * 0.5;
      const cols: number[] = [];
      for (let col = Math.floor((-halfX - shift) / across) - 1; shift + col * across < halfX + across; col++) cols.push(col);
      // Calm night air between the rows
      const air = skies[wrap(row, 2)];
      for (const [rise, color, off] of [[0.66, night ? light(look, air, 0.1) : light(look, air, 0.4), 0.95], [0, air, 0]] as const) pen.form(color, (c) => {
        const start = Math.floor(-halfX / 1.9) - 2;
        c.moveTo(start * 1.9 + off, base + 1);
        c.lineTo(start * 1.9 + off, base - 7.8 - rise);
        for (let k = start; k * 1.9 < halfX + 2; k++) {
          const [bump, second] = rolls(cellAt(row, k, 9), 2);
          const top = base - 8.6 - rise - (rise ? second : bump) * 0.6;
          c.bezierCurveTo(k * 1.9 + 0.2 + off, top, k * 1.9 + 1.7 + off, top, (k + 1) * 1.9 + off, base - 7.8 - rise);
        }
        c.lineTo(halfX + 5, base + 1);
        c.closePath();
      }, 0);
      for (const col of cols) {
        const x = shift + (col + 0.5) * across;
        const [starRoll, cloudRoll, , cloudX] = rolls(cellAt(row, col, 2), 4);
        for (let k = 0; k < 4; k++) pen.disc(night ? pale : light(look, air, 0.8), x + ((starRoll * (k + 3) * 7) % 1 - 0.5) * across, base - 8 + ((starRoll * (k + 2) * 13) % 1) * 1.4, 0.035 + (k % 2) * 0.02);
        if (cloudRoll < 0.4) {
          const [cx, cy] = [x + (cloudX - 0.5) * 2, base - 7.3];
          for (const [dx, dy, r] of [[-0.6, 0.05, 0.24], [-0.2, -0.12, 0.36], [0.3, -0.04, 0.3], [0.7, 0.08, 0.2]]) pen.disc(night ? light(look, air, 0.1) : light(look, air, 0.55), cx + dx, cy + dy, r);
          pen.flat(night ? light(look, air, 0.1) : light(look, air, 0.55), cx - 0.7, cy + 0.04, 1.5, 0.24);
        }
        if (wrap(col + row * 2 + Math.floor(craneRoll * 3), 3) === 0 && starRoll < city * 1.3) pen.at(x + across / 2, base, 1, (own) => crane(own, p, look, night ? toned(look, p.gold, 0.5) : toned(look, p.red, 0.42), 7.4), 0, cloudX < 0.5);
      }
      // Houses. The tall thin ones stand behind.
      for (const depth of [0, 1]) for (const col of cols) {
        const [tall, kind, jitter, corner, roofRoll, wideRoll] = rolls(cellAt(row, col, 3 + depth), 6);
        const here = wrap(col * 2 + row + depth, 3);
        const cell = [1.42, 1.06, 0.58][depth ? wrap(here, 2) : 2 - wrap(here, 2)] * windowSize;
        const w = (depth ? 3.9 + wideRoll * 1.0 : 2.5 + wideRoll) * 1;
        const x = shift + (col + (depth ? 0.5 : 0)) * across + (jitter - 0.5) * 0.7;
        const high = (depth ? 3.9 + tall * 1.9 : 6.0 + tall * 1.3) * mix(0.78, 1.04, city);
        const hue = hueOf(col * 3 + row * 2 + depth * 2 + 1);
        const wall = night ? toned(look, lerpColor(bg, hue, 0.65), 0.24 + depth * 0.05) : toned(look, hue, single ? 0.42 + depth * 0.12 : 0.46 + depth * 0.08);
        const side = deep(look, wall, 0.26);
        const key = (n: number) => [row * 8 + depth * 2 + n, col, 7] as const;
        const h = down + 3.5;
        const top = base - high;
        const cap = light(look, wall, 0.34);
        if (kind < 0.44) { // Seen over the corner
          const split = 0.36 + corner * 0.28;
          const [a, b] = corner < 0.5 ? [w * (1 - split), w * split] : [w * split, w * (1 - split)];
          const k = 0.2;
          face(key(0), x - w / 2, top + a * k, a, h, -k, cell, wall, col + row);
          face(key(1), x - w / 2 + a, top, b, h, k, cell, side, col + row);
          pen.poly(cap, [[x - w / 2 - 0.08, top + a * k], [x - w / 2 + a, top - 0.02], [x + w / 2 + 0.08, top + b * k], [x + w / 2 + 0.08, top + b * k + 0.17], [x - w / 2 + a, top + 0.15], [x - w / 2 - 0.08, top + a * k + 0.17]]);
          pen.line(deep(look, side, 0.4), 0.05, [x - w / 2 + a, top + 0.15], [x - w / 2 + a, top + h]);
        } else {
          // A roof garden, a water tank or a sign without a word
          if (roofRoll < 0.3) {
            for (const dx of [-0.24, 0.24]) pen.line(p.dark, 0.06, [x + dx, top], [x + dx * 0.8, top - 0.4]);
            pen.box(p.wood, x - 0.4, top - 0.96, 0.8, 0.62, 0.04);
            pen.poly(p.red, [[x - 0.46, top - 0.94], [x, top - 1.3], [x + 0.46, top - 0.94]]);
            for (const y of [-0.8, -0.52]) pen.line(p.dark, 0.03, [x - 0.39, top + y], [x + 0.39, top + y]);
          } else if (roofRoll < 0.62) for (const [n, dx] of [-0.9, -0.3, 0.4, 0.96].entries()) {
            pen.line(p.wood, 0.05, [x + dx, top], [x + dx, top - 0.3]);
            pen.ball(n % 2 ? p.leaf : light(look, p.leaf, 0.2), x + dx, top - 0.5 - (n % 2) * 0.08, 0.28, 0.32);
          } else {
            for (const dx of [-0.4, 0.4]) pen.line(p.dark, 0.06, [x + dx, top], [x + dx, top - 0.3]);
            pen.box(p.dark, x - 0.72, top - 1.26, 1.44, 1.0, 0.08);
            const neon = light(look, p.gold, 0.3);
            pen.curve(neon, 0.075, [[x - 0.32, top - 0.86], [x + 0.18, top - 0.86], [x + 0.12, top - 0.46], [x - 0.24, top - 0.46]], true);
            pen.arc(neon, 0.075, x + 0.24, top - 0.68, 0.12, -1.4, 1.4);
            for (const dx of [-0.18, 0.04]) pen.curve(light(look, p.red, 0.34), 0.06, [[x + dx, top - 0.94], [x + dx + 0.06, top - 1.02], [x + dx, top - 1.12]]);
          }
          pen.box(cap, x - w / 2 - 0.08, top - 0.08, w + 0.16, 0.26, 0.02);
          face(key(0), x - w / 2, top + 0.14, w, h, 0, cell, wall, col + row);
          const shade = withAlpha(ink, night ? 0.3 : 0.16);
          pen.flat(shade, x + w / 2 - 0.02, top + 0.2, 0.18, h);
          pen.line(deep(look, wall, 0.6), 0.034, [x - w / 2, top + 0.14], [x - w / 2, top + h]);
          pen.line(deep(look, wall, 0.6), 0.034, [x + w / 2, top + 0.14], [x + w / 2, top + h]);
        }
      }
    }
    ctx.restore();
  },
};
