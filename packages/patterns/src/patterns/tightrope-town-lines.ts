import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, enterVisibleFrame, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'ropeSpacing', label: 'Rope Spacing', min: 0.85, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'sag', label: 'Sag', min: 0.3, max: 1, step: 0.05, defaultValue: 0.65 },
  { type: 'slider', key: 'walkers', label: 'Walkers', min: 0.35, max: 1, step: 0.05, defaultValue: 0.8 },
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
}
type Dress = (k: number) => Outfit;

interface Walker {
  /** How hard it pulls the rope down; a grown-up is 1 */
  weight: number;
  /** Room on the rope */
  wide: number;
  draw: (pen: Pen, dress: Dress, things: Things) => void;
}

// ── Who is on the way: feet or wheels on y = 0, on their way to the right ─────────

const step = (hands: Pose['hands'], more: Partial<Pose> = {}): Pose => ({ hip: [0, -0.45], neck: [0.02, -0.77], hands, feet: [[-0.17, 0], [0.16, 0]], ...more });

const wheel = (pen: Pen, color: string, x: number, r: number, spokes = 6) => {
  pen.arc(deep(pen.look, color, 0.7), r * 0.34, x, -r, r * 0.84, 0, TAU);
  pen.arc(color, r * 0.2, x, -r, r * 0.84, 0, TAU);
  for (let i = 0; i < spokes; i++) pen.line(color, 0.018, [x, -r], [x + Math.cos((i / spokes) * TAU) * r * 0.8, -r + Math.sin((i / spokes) * TAU) * r * 0.8]);
};

const umbrella = (pen: Pen, color: string, second: string, x: number, y: number, r: number, tilt = 0) => pen.at(x, y, r, (one) => {
  one.line(pen.look.ink, 0.07, [0, 0.0], [0, 1.1]);
  const top = (c: Ctx) => {
    c.moveTo(-1, 0.12);
    c.bezierCurveTo(-0.9, -0.95, 0.9, -0.95, 1, 0.12);
    for (let i = 0; i < 4; i++) c.quadraticCurveTo(0.75 - i * 0.5, -0.12, 0.5 - i * 0.5, 0.12);
    c.closePath();
  };
  one.form(color, top, 0.06);
  one.clip(top, () => {
    for (const s of [-1, 1]) one.form(second, (c) => {
      c.moveTo(0, -0.7);
      c.quadraticCurveTo(s * 0.72, -0.5, s * 0.99, 0.2);
      c.lineTo(s * 0.5, 0.2);
      c.quadraticCurveTo(s * 0.4, -0.4, 0, -0.7);
    }, 0);
  });
  one.line(pen.look.ink, 0.08, [0, -0.68], [0, -0.82]);
}, tilt);

const bag = (pen: Pen, color: string, x: number, y: number, w: number, h: number) => {
  pen.arc(color, 0.026, x, y, w * 0.26, Math.PI, TAU);
  pen.box(color, x - w / 2, y, w, h, 0.02);
};

const WALKERS: readonly Walker[] = [
  { // Shopping on a yoke
    weight: 1.4,
    wide: 1.7,
    draw: (pen, dress, things) => drawPerson(pen, dress(0), step([[-0.24, -0.8], [0.26, -0.82]], { arms: [-1, 1] }), (p) => {
      p.curve(things.wood, 0.055, [[-0.74, -0.74], [-0.3, -0.84], [0.3, -0.84], [0.76, -0.74]]);
      for (const [x, color] of [[-0.7, things.red], [0.72, things.brass]] as const) {
        for (const dx of [-0.12, 0.12]) p.line(things.wood, 0.02, [x, -0.74], [x + dx, -0.42]);
        p.limb(things.leaf, [[x - 0.05, -0.4], [x - 0.1, -0.6]], [0.04, 0.05]);
        p.limb(things.brass, [[x + 0.05, -0.4], [x + 0.12, -0.62]], [0.035, 0.035]);
        p.box(color, x - 0.17, -0.42, 0.34, 0.28, 0.02);
      }
    }),
  },
  { // Pram
    weight: 1.5,
    wide: 1.6,
    draw: (pen, dress, things) => {
      pen.at(-0.34, 0, 1, (body) => drawPerson(body, dress(0), step([[0.36, -0.6], [0.34, -0.56]], { neck: [0.06, -0.77] })));
      wheel(pen, things.metal, 0.24, 0.15);
      wheel(pen, things.metal, 0.66, 0.15);
      pen.line(things.metal, 0.035, [0.0, -0.58], [0.18, -0.46]);
      pen.form(things.cloth, (c) => {
        c.moveTo(0.12, -0.52);
        c.lineTo(0.78, -0.52);
        c.quadraticCurveTo(0.76, -0.24, 0.45, -0.24);
        c.quadraticCurveTo(0.14, -0.24, 0.12, -0.52);
      });
      pen.form(things.cloth, (c) => {
        c.moveTo(0.45, -0.52);
        c.arc(0.45, -0.52, 0.34, -Math.PI / 2, 0);
        c.closePath();
      });
      for (const t of [0.3, 0.62]) pen.line(light(pen.look, things.cloth, 0.4), 0.022, [0.45, -0.52], [0.45 + Math.sin(t * 1.57) * 0.34, -0.52 - Math.cos(t * 1.57) * 0.34]);
      pen.ball(dress(1).skin, 0.3, -0.58, 0.09);
      pen.disc(things.paper, 0.27, -0.64, 0.08, 0.05, -0.4);
    },
  },
  { // Unicycle and juggling
    weight: 1.1,
    wide: 1.2,
    draw: (pen, dress, things) => {
      wheel(pen, things.red, 0, 0.27, 8);
      pen.line(things.metal, 0.045, [0, -0.27], [0, -0.68]);
      pen.box(things.wood, -0.12, -0.72, 0.24, 0.07, 0.03);
      pen.at(0, -0.26, 0.96, (body) => drawPerson(body, dress(0), { hip: [0, -0.52], neck: [0.02, -0.84], hands: [[-0.28, -0.8], [0.3, -0.84]], feet: [[-0.09, -0.1], [0.1, 0.1]], arms: [-1, 1], nod: -0.16, mood: 'wow' }));
      [things.brass, things.cloth, things.leaf, things.red, things.paper].forEach((color, i) => {
        const a = Math.PI * (1.08 + i * 0.21);
        pen.ball(color, Math.cos(a) * 0.42, -1.12 + Math.sin(a) * 0.36, 0.065);
      });
    },
  },
  { // The dog goes first
    weight: 1.3,
    wide: 1.7,
    draw: (pen, dress, things) => {
      pen.at(0.52, 0, 0.6, (dog) => drawDog(dog, things.brass, pen.look.ink, things.red));
      pen.curve(things.red, 0.026, [[-0.16, -0.62], [0.3, -0.52], [0.76, -0.46]]);
      pen.at(-0.42, 0, 1, (body) => drawPerson(body, dress(0), step([[-0.34, -0.72], [0.27, -0.64]], { arms: [-1, 1], neck: [-0.03, -0.77] })));
    },
  },
  { // Umbrella and small steps
    weight: 0.9,
    wide: 1.2,
    draw: (pen, dress, things) => drawPerson(pen, { ...dress(0), dress: 'skirt' }, step([[-0.32, -0.7], [0.24, -0.9]], { arms: [-1, 1], feet: [[-0.1, 0], [0.12, 0]] }), (p) => umbrella(p, things.red, things.paper, 0.27, -1.24, 0.42, 0.12)),
  },
  { // The long pole
    weight: 1.1,
    wide: 1.5,
    draw: (pen, dress, things) => drawPerson(pen, { ...dress(0), cap: 'topper' }, step([[-0.2, -0.56], [0.22, -0.56]], { arms: [-1, 1] }), (p) => {
      p.limb(things.wood, [[-0.98, -0.42], [0, -0.58], [0.98, -0.42]], [0.022, 0.03, 0.022]);
      for (const s of [-1, 1]) p.ball(things.red, s * 0.98, -0.42, 0.05);
    }),
  },
  { // A waiter with too much on the trays
    weight: 1.2,
    wide: 1.3,
    draw: (pen, dress, things) => drawPerson(pen, { ...dress(0), cap: 'none', top: things.paper, trim: things.red, striped: false }, step([[-0.4, -0.84], [0.36, -0.9]], { arms: [-1, 1] }), (p) => {
      for (const x of [-0.42, 0.38]) p.ball(things.metal, x, x < 0 ? -0.89 : -0.95, 0.24, 0.045);
      p.box(things.red, 0.22, -1.2, 0.32, 0.22, 0.03);
      p.flat(things.paper, 0.22, -1.2, 0.32, 0.08, 0.03);
      p.ball(things.red, 0.38, -1.25, 0.045);
      for (const x of [-0.5, -0.36]) p.poly(things.brass, [[x - 0.05, -1.12], [x + 0.05, -1.12], [x + 0.04, -0.92], [x - 0.04, -0.92]]);
      p.box(things.paper, 0.02, -0.52, 0.12, 0.3, 0.02);
    }),
  },
  { // The post comes by bicycle
    weight: 1.5,
    wide: 1.9,
    draw: (pen, dress, things) => {
      wheel(pen, things.metal, -0.42, 0.28, 8);
      wheel(pen, things.metal, 0.46, 0.28, 8);
      for (const [a, b] of [[[-0.42, -0.28], [-0.18, -0.62]], [[-0.18, -0.62], [0.3, -0.62]], [[-0.18, -0.62], [0, -0.26]], [[0, -0.26], [0.3, -0.62]], [[-0.42, -0.28], [0, -0.26]], [[0.46, -0.28], [0.3, -0.78]], [[0.3, -0.78], [0.18, -0.82]]] as [Dot, Dot][]) pen.line(things.red, 0.05, a, b);
      pen.box(things.brass, 0.38, -0.86, 0.34, 0.26, 0.03);
      for (const [x, turn] of [[0.46, -0.2], [0.58, 0.14]] as const) pen.at(x, -0.9, 1, (letter) => letter.box(things.paper, -0.09, -0.09, 0.18, 0.13, 0.01), turn);
      pen.at(-0.2, -0.2, 0.96, (body) => drawPerson(body, { ...dress(0), cap: 'cap', dress: 'trousers' }, { hip: [0, -0.52], neck: [0.14, -0.82], hands: [[0.42, -0.66], [0.4, -0.64]], feet: [[0.1, 0.04], [0.28, -0.16]] }));
    },
  },
  { // Newspaper, and no eyes for the depth
    weight: 1.1,
    wide: 1.1,
    draw: (pen, dress, things) => drawPerson(pen, { ...dress(0), cap: 'brim' }, step([[0.3, -0.72], [0.22, -0.66]], { nod: 0.14 }), (p) => {
      p.poly(things.paper, [[0.12, -0.52], [0.18, -0.94], [0.5, -0.98], [0.46, -0.56]]);
      for (const y of [-0.86, -0.78, -0.7, -0.62]) p.line(deep(p.look, things.paper, 0.4), 0.018, [0.22, y], [0.43, y - 0.03]);
      p.box(things.wood, -0.3, -0.5, 0.26, 0.2, 0.02);
    }),
  },
  { // Two people, one ladder
    weight: 2.1,
    wide: 2.4,
    draw: (pen, dress, things) => {
      pen.at(-0.72, 0, 1, (body) => drawPerson(body, { ...dress(0), cap: 'cap' }, step([[-0.3, -0.6], [0.08, -0.72]], { arms: [-1, 1] })));
      pen.at(0.7, 0, 1, (body) => drawPerson(body, { ...dress(1), cap: 'cap' }, step([[0.3, -0.6], [0.02, -0.72]], { arms: [1, 1] })));
      for (const y of [-0.76, -0.62]) pen.line(things.wood, 0.05, [-1.1, y], [1.1, y]);
      for (let i = 0; i < 9; i++) pen.line(things.wood, 0.036, [-1.02 + i * 0.255, -0.76], [-1.02 + i * 0.255, -0.62]);
      pen.at(0.02, -0.78, 0.44, (cat) => drawCat(cat, pen.look.ink, things.brass, 'sleep'));
    },
  },
  { // A nap on the way
    weight: 1,
    wide: 1.7,
    draw: (pen, dress, things) => {
      pen.at(-0.52, -0.08, 1, (body) => drawPerson(body, dress(0), { hip: [-0.02, -0.46], neck: [0, -0.8], hands: [[0.14, -0.6], [0.12, -0.56]], feet: [[-0.06, 0], [0.1, -0.02]], mood: 'sleep', legs: [1, -1] }), Math.PI / 2 - 0.02);
      pen.box(things.paper, 0.28, -0.16, 0.36, 0.14, 0.06);
      pen.line(things.red, 0.04, [-0.02, 0.02], [-0.02, 0.5]);
      for (const [r, dx] of [[0.05, 0], [0.075, 0.12], [0.1, 0.28]] as const) pen.arc(pen.look.night ? things.paper : pen.look.ink, 0.022, 0.6 + dx, -0.5 - dx * 1.1, r, 0.3, 5.6);
    },
  },
  { // The heaviest neighbour is the most careful one
    weight: 6,
    wide: 2.1,
    draw: (pen, _, things) => {
      pen.at(0, 0, 1.24, (animal) => {
        drawElephant(animal, things.hide, things.red, things.brass, [[0.62, -0.72], [0.82, -0.66], [0.92, -0.86], [0.84, -1.0]]);
      });
      umbrella(pen, things.cloth2, things.paper, 1.04, -1.72, 0.44, 0.08);
    },
  },
  { // Late for school
    weight: 0.7,
    wide: 1.1,
    draw: (pen, dress, things) => {
      for (const x of [-0.3, 0.34]) wheel(pen, things.metal, x, 0.1, 4);
      pen.line(things.leaf, 0.055, [-0.32, -0.14], [0.3, -0.14], [0.22, -0.72]);
      pen.line(things.leaf, 0.045, [0.12, -0.72], [0.32, -0.74]);
      pen.at(-0.06, -0.16, 0.8, (body) => drawPerson(body, dress(0), { hip: [-0.08, -0.45], neck: [0.02, -0.76], hands: [[0.34, -0.72], [0.32, -0.68]], feet: [[-0.42, -0.06], [0.04, 0]], mood: 'sing' }, (p) => p.box(things.red, -0.26, -0.8, 0.2, 0.32, 0.05)));
    },
  },
  { // Tuba practice
    weight: 1.6,
    wide: 1.3,
    draw: (pen, dress, things) => drawPerson(pen, dress(0), step([[0.1, -0.6], [0.28, -0.56]], { mood: 'blow' }), (p) => {
      p.stroke(deep(p.look, things.brass, 0.6), 0.15, (c) => c.ellipse(0.06, -0.52, 0.27, 0.2, 0.2, 0, TAU));
      p.stroke(things.brass, 0.12, (c) => c.ellipse(0.06, -0.52, 0.27, 0.2, 0.2, 0, TAU));
      p.limb(things.brass, [[-0.2, -0.54], [-0.3, -0.96], [-0.26, -1.16]], [0.06, 0.09, 0.14]);
      p.poly(things.brass, [[-0.42, -1.12], [-0.58, -1.42], [0.0, -1.48], [-0.1, -1.14]]);
      p.ball(deep(p.look, things.brass, 0.34), -0.29, -1.45, 0.29, 0.08, -0.08);
    }),
  },
  { // A family of cats
    weight: 0.5,
    wide: 2.1,
    draw: (pen, _, things) => {
      const furs = [things.brass, things.paper, pen.look.night ? things.hide : pen.look.ink];
      for (const [i, size] of [0.44, 0.5, 0.74].entries()) pen.at([-0.78, -0.24, 0.5][i], 0, size, (cat) => drawCat(cat, furs[i], i === 2 && !pen.look.night ? things.brass : pen.look.ink, 'walk'));
    },
  },
  { // Upside down is a way to travel, too
    weight: 0.9,
    wide: 1.0,
    draw: (pen, dress) => drawPerson(pen, { ...dress(0), cap: 'none', dress: 'trousers' }, { hip: [0.02, -0.72], neck: [-0.02, -0.38], hands: [[-0.14, -0.03], [0.12, -0.03]], feet: [[-0.3, -1.06], [0.34, -1.0]], arms: [1, -1], legs: [1, -1], soles: [2.6, 2.4], mood: 'wow' }),
  },
  { // Pumpkins for the soup
    weight: 2,
    wide: 1.7,
    draw: (pen, dress, things) => {
      wheel(pen, things.metal, 0.72, 0.17);
      pen.line(things.wood, 0.05, [-0.1, -0.52], [0.7, -0.2]);
      for (const [x, y, r] of [[0.36, -0.56, 0.17], [0.62, -0.54, 0.16], [0.48, -0.74, 0.15]] as const) {
        pen.ball(things.brass, x, y, r, r * 0.82);
        for (const dx of [-0.45, 0.45]) pen.curve(deep(pen.look, things.brass, 0.35), 0.02, [[x, y - r * 0.8], [x + dx * r * 1.2, y], [x, y + r * 0.8]]);
        pen.line(things.leaf, 0.04, [x, y - r * 0.78], [x + 0.03, y - r * 1.05]);
      }
      pen.poly(things.red, [[0.16, -0.5], [0.84, -0.5], [0.72, -0.22], [0.32, -0.22]]);
      pen.line(things.wood, 0.045, [0.34, -0.22], [0.26, 0]);
      pen.at(-0.4, 0, 1, (body) => drawPerson(body, { ...dress(0), cap: 'straw' }, step([[0.34, -0.5], [0.32, -0.48]], { neck: [0.05, -0.77] })));
    },
  },
  { // Fish like the view as well
    weight: 1.1,
    wide: 1.1,
    draw: (pen, dress, things) => {
      drawPerson(pen, { ...dress(0), cap: 'none', style: 0 }, step([[-0.4, -0.66], [0.4, -0.66]], { arms: [-1, 1] }));
      pen.ball(light(pen.look, things.water, 0.3), 0.02, -1.23, 0.25, 0.22);
      pen.flat(light(pen.look, things.water, 0.7), -0.16, -1.4, 0.36, 0.05, 0.02);
      pen.at(0.03, -1.2, 0.2, (fish) => {
        fish.facet(things.red, [-0.3, 0], [-0.7, -0.3], [-0.7, 0.3]);
        fish.ball(things.red, 0.05, 0, 0.44, 0.27, 0, 0);
        fish.disc(pen.look.ink, 0.26, -0.06, 0.06);
      });
    },
  },
  { // A hen crosses the street
    weight: 0.3,
    wide: 0.9,
    draw: (pen, _, things) => {
      for (const x of [-0.04, 0.1]) pen.line(things.brass, 0.035, [x, -0.16], [x + (x > 0 ? 0.05 : -0.05), 0]);
      pen.blob(things.paper, [[-0.42, -0.62], [-0.2, -0.42], [0.06, -0.46], [0.18, -0.72], [0.34, -0.7], [0.32, -0.34], [0.1, -0.12], [-0.2, -0.16], [-0.38, -0.36]]);
      pen.blob(deep(pen.look, things.paper, 0.2), [[-0.24, -0.38], [0.04, -0.38], [0.1, -0.26], [-0.08, -0.2]], 0.012);
      for (const [x, y] of [[0.18, -0.76], [0.25, -0.79], [0.32, -0.75]] as const) pen.disc(things.red, x, y, 0.045);
      pen.facet(things.brass, [0.34, -0.68], [0.46, -0.62], [0.34, -0.6]);
      pen.disc(things.red, 0.34, -0.55, 0.035, 0.05);
      pen.disc(pen.look.ink, 0.27, -0.66, 0.024);
    },
  },
  { // After you! No, after you!
    weight: 2,
    wide: 1.8,
    draw: (pen, dress, things) => {
      const bow = (hand: Dot): Pose => ({ hip: [-0.06, -0.44], neck: [0.12, -0.7], hands: [[-0.08, -0.5], hand], feet: [[-0.12, 0], [0.06, 0]], arms: [-1, 1], nod: 0.2 });
      pen.at(-0.44, 0, 1, (body) => drawPerson(body, { ...dress(0), cap: 'none' }, bow([0.1, -1.0]), (p) => {
        p.box(things.red, 0.02, -1.22, 0.24, 0.18, [0.05, 0.05, 0, 0]);
        p.box(things.red, -0.06, -1.06, 0.4, 0.05, 0.02);
      }));
      pen.at(0.44, 0, 1, (body) => drawPerson(body, { ...dress(1), cap: 'none' }, bow([0.1, -1.0]), (p) => {
        p.box(things.cloth, 0.02, -1.22, 0.24, 0.18, [0.05, 0.05, 0, 0]);
        p.box(things.cloth, -0.06, -1.06, 0.4, 0.05, 0.02);
      }), 0, true);
    },
  },
  { // Rush hour
    weight: 3,
    wide: 2.7,
    draw: (pen, dress, things) => {
      const wait = step([[0.18, -0.5], [0.24, -0.62]], { feet: [[-0.09, 0], [0.09, 0]], mood: 'grim' });
      for (const [i, x] of [-1.0, -0.44, 0.1].entries()) pen.at(x, 0, i === 1 ? 0.78 : 1, (body) => {
        drawPerson(body, dress(i % 2), wait);
        if (i === 1) body.box(things.red, -0.24, -0.78, 0.2, 0.3, 0.05);
        else bag(body, i ? things.cloth2 : things.brass, 0.22, -0.48, 0.24, 0.26);
      });
      // A small traffic light holds them up
      pen.line(things.metal, 0.05, [0.78, 0], [0.78, -0.92]);
      pen.box(pen.look.ink, 0.66, -1.34, 0.24, 0.48, 0.05);
      pen.ball(things.red, 0.78, -1.23, 0.075);
      pen.ball(deep(pen.look, things.leaf, 0.6), 0.78, -1.0, 0.075);
      for (const a of [-0.7, 0, 0.7]) pen.line(things.red, 0.022, [0.78 + Math.sin(a) * 0.2, -1.26 - Math.cos(a) * 0.14], [0.78 + Math.sin(a) * 0.28, -1.26 - Math.cos(a) * 0.24]);
    },
  },
];

// ── Ropes ─────────

interface Load {
  x: number;
  weight: number;
}

/** The line of a rope: its bending moment over its pull, exact for ropes that hang flat */
function hangs(length: number, loads: readonly Load[], own: number) {
  return (x: number) => {
    let moment = (own * x * (length - x)) / 2;
    for (const load of loads) moment += load.weight * (x < load.x ? (x * (length - load.x)) / length : (load.x * (length - x)) / length);
    return moment;
  };
}

// ── Houses ─────────

const TOWER = 2.1;

function drawTower(pen: Pen, colors: { wall: string; trim: string; roof: string; door: string; glass: string; lit: string }, things: Things, x: number, top: number, bottom: number, anchors: readonly number[], roll: number) {
  const { look } = pen;
  const { wall, trim, roof, door, glass, lit } = colors;
  const kind = Math.floor(roll * 4);
  const mid = x + TOWER / 2;
  if (kind === 0) {
    pen.poly(roof, [[x - 0.16, top], [mid, top - 1.9], [x + TOWER + 0.16, top]]);
    pen.poly(deep(look, roof, 0.2), [[mid, top - 1.9], [x + TOWER + 0.16, top], [mid + 0.3, top]], 0);
    pen.line(things.brass, 0.05, [mid, top - 1.9], [mid, top - 2.3]);
    pen.ball(things.brass, mid, top - 2.32, 0.09);
  } else if (kind === 1) {
    pen.box(wall, x + 1.3, top - 1.5, 0.36, 1, 0.02);
    pen.box(trim, x + 1.24, top - 1.58, 0.48, 0.12, 0.02);
    pen.poly(roof, [[x - 0.16, top], [x + 0.4, top - 1.0], [x + TOWER - 0.4, top - 1.0], [x + TOWER + 0.16, top]]);
    pen.box(trim, mid - 0.3, top - 0.72, 0.6, 0.72, [0.3, 0.3, 0, 0]);
    pen.box(lit, mid - 0.2, top - 0.6, 0.4, 0.56, [0.2, 0.2, 0, 0], 0.014);
  } else if (kind === 2) {
    pen.form(roof, (c) => {
      c.moveTo(x - 0.05, top);
      c.bezierCurveTo(x - 0.2, top - 0.9, mid - 0.2, top - 0.8, mid, top - 1.6);
      c.bezierCurveTo(mid + 0.2, top - 0.8, x + TOWER + 0.2, top - 0.9, x + TOWER + 0.05, top);
      c.closePath();
    });
    pen.line(things.brass, 0.05, [mid, top - 1.6], [mid, top - 1.95]);
    pen.ball(things.brass, mid, top - 1.98, 0.09);
  } else for (let i = 0; i < 4; i++) {
    pen.box(wall, x + 0.12 + i * 0.24, top - 0.3 - i * 0.32, TOWER - 0.24 - i * 0.48, 0.4, 0.02);
    pen.box(trim, x + 0.06 + i * 0.24, top - 0.36 - i * 0.32, TOWER - 0.12 - i * 0.48, 0.09, 0.02);
  }
  pen.box(wall, x, top, TOWER, bottom - top, 0);
  pen.flat(withAlpha(look.ink, 0.12), x + TOWER * 0.68, top, TOWER * 0.32, bottom - top);
  pen.box(trim, x - 0.1, top - 0.08, TOWER + 0.2, 0.16, 0.03);
  for (const side of [0, 1]) for (let k = 0; k * 0.5 < bottom - top; k++) pen.flat(trim, side ? x + TOWER - 0.2 + (k % 2) * 0.06 : x, top + 0.14 + k * 0.5, 0.2 - (k % 2) * 0.06, 0.24);
  // Doors where the ropes begin, windows in between
  const taken: number[] = [];
  for (const y of anchors) {
    taken.push(y);
    for (const side of [0, 1]) {
      const dx = side ? x + TOWER - 0.52 : x + 0.52;
      if (!anchors.length) continue;
      pen.box(trim, dx - 0.34, y - 1.28, 0.68, 1.28, [0.34, 0.34, 0, 0]);
      pen.box(door, dx - 0.26, y - 1.2, 0.52, 1.2, [0.26, 0.26, 0, 0]);
      pen.flat(lit, dx - 0.12, y - 1.04, 0.24, 0.24, [0.12, 0.12, 0, 0]);
      pen.disc(things.brass, dx + (side ? 0.16 : -0.16), y - 0.56, 0.035);
    }
  }
  for (let k = 0, y = top + 0.4; y < bottom + 1; k++, y += 0.92) {
    if (taken.some((at) => y + 0.72 > at - 1.42 && y < at + 0.42)) continue;
    for (const i of [0, 1]) {
      const wx = x + 0.52 + i * 1.06;
      const bright = (k * 0.618 + i * 0.41 + roll * 3) % 1 < (look.night ? 0.55 : 0.25);
      pen.box(trim, wx - 0.28, y - 0.04, 0.56, 0.7, 0.03);
      pen.box(bright ? lit : glass, wx - 0.21, y + 0.03, 0.42, 0.56, 0.02, 0.014);
      pen.line(trim, 0.04, [wx, y + 0.03], [wx, y + 0.58]);
      pen.line(trim, 0.04, [wx - 0.2, y + 0.28], [wx + 0.2, y + 0.28]);
      pen.box(trim, wx - 0.34, y + 0.62, 0.68, 0.08, 0.02);
    }
  }
}

// scheme-mode: semantic — bg for the sky and the haze, foregrounds for houses, ropes and people
export const tightropeTownLines: PatternGenerator = {
  name: 'tightrope-town-lines',
  displayName: 'Tightrope Town Lines',
  description:
    'A town where nobody uses the street: people shop, push prams, cycle, walk the dog and take a nap on tightropes between tall thin houses. Every rope sags under the weight on it, and even an elephant with an umbrella is on the way.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const ropeSpacing = getParam(options, paramDefs, 'ropeSpacing');
    const sag = getParam(options, paramDefs, 'sag');
    const walkers = getParam(options, paramDefs, 'walkers');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.127, 22);
    const [slideX, slideY, firstHue, firstWalker, strideRoll] = rolls(forkRand(rand), 5);
    const stride = pick([2, 4, 5, 8, 10], strideRoll);
    const towerAt = forkPlaces(rand);
    const ropeAt = forkPlaces(rand);

    // The street lies at the foot of the picture, so the scene belongs to the visible frame
    const { width, height } = enterVisibleFrame(ctx, options);
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.02);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const colors = single ? [look.brights[0], look.brights[1], look.brights[2]] : look.brights;
    const things: Things = {
      wood: near(look, 28, night ? 0.56 : 0.4),
      metal: toned(look, lerpColor(near(look, 215, 0.6), pale, 0.4), night ? 0.66 : 0.6),
      brass: near(look, 45, night ? 0.78 : 0.7),
      leaf: near(look, 135, night ? 0.56 : 0.4),
      red: near(look, 6, single ? 0.3 : 0.46),
      paper: toned(look, pale, night ? 0.94 : 0.99),
      water: near(look, 205, 0.55),
      cloth: near(look, 215, night ? 0.5 : 0.4),
      cloth2: near(look, 300, night ? 0.56 : 0.46),
      hide: toned(look, lerpColor(near(look, 230, 0.5), pale, 0.2), night ? 0.56 : 0.58),
    };
    const skyTop = night ? toned(look, lerpColor(bg, near(look, 230, 0.2), 0.6), 0.09) : lerpColor(bg, near(look, 200, 0.62), single ? 0.26 : 0.6);
    const skyLow = night ? toned(look, lerpColor(bg, near(look, 20, 0.5), 0.35), 0.26) : lerpColor(bg, near(look, 30, 0.86), single ? 0.05 : 0.45);
    const sky = ctx.createLinearGradient(0, -halfY, 0, halfY * 0.5);
    sky.addColorStop(0, skyTop);
    sky.addColorStop(1, skyLow);
    pen.flat(sky, -halfX - 1, -halfY - 1, halfX * 2 + 2, halfY * 2 + 2);

    const span = 7.4;
    const period = span + TOWER;
    const offX = (slideX - 0.5) * period - TOWER / 2;
    /** The eye is high up: the street vanishes in the upper half */
    const eye = -halfY * 0.42 + (slideY - 0.5) * 0.8;
    const deepStreet = (halfY - eye) * 2.1;
    const cols: number[] = [];
    for (let col = Math.floor((-halfX - offX) / period) - 1; offX + col * period < halfX; col++) cols.push(col);
    const hueAt = (k: number) => colors[wrap(k + Math.floor(firstHue * 7), colors.length)];

    // ── The street canyon between two towers
    for (const col of cols) {
      const [l, r] = [offX + col * period + TOWER, offX + (col + 1) * period];
      if (r < -halfX - 0.5 || l > halfX + 0.5) continue;
      const middle = (l + r) / 2;
      const at = (x: number, y: number, z: number): Dot => [middle + (x - middle) / z, eye + y / z];
      const mist = (color: string, z: number) => lerpColor(color, skyLow, Math.min(0.86, 0.3 + (z - 1) * 0.095));
      pen.clip((c) => c.rect(l - 0.1, -halfY - 1, r - l + 0.2, halfY * 2 + 2), () => {
        const far = 9;
        const road = night ? toned(look, lerpColor(bg, near(look, 230, 0.4), 0.5), 0.26) : toned(look, near(look, 225, 0.6), single ? 0.7 : 0.62);
        pen.facet(mist(light(look, road, 0.4), 2.4), at(l, deepStreet, 1), at(l, deepStreet, far), at(r, deepStreet, far), at(r, deepStreet, 1));
        pen.facet(mist(road, 2.2), at(l + 1.5, deepStreet, 1), at(l + 1.5, deepStreet, far), at(r - 1.5, deepStreet, far), at(r - 1.5, deepStreet, 1));
        for (let z = 1.7; z < far; z *= 1.16) pen.facet(mist(things.paper, z), at(middle - 0.12, deepStreet, z), at(middle - 0.12, deepStreet, z * 1.07), at(middle + 0.12, deepStreet, z * 1.07), at(middle + 0.12, deepStreet, z));
        const edges = [1, 1.5, 2.15, 3, 4.2, 6, 9];
        for (let i = edges.length - 2; i >= 0; i--) for (const side of [0, 1]) {
          const [z0, z1] = [edges[i], edges[i + 1]];
          const [tall, hue, lift] = rolls(towerAt(col, i, side), 3);
          const x = side ? r : l;
          const top = -mix(1.2, 5.2, tall) - i * 0.4;
          const wall = mist(night ? toned(look, lerpColor(hueAt(Math.floor(hue * 8)), bg, 0.4), 0.3) : toned(look, hueAt(Math.floor(hue * 8)), 0.66), z0 + 0.6);
          pen.facet(side ? deep(look, wall, 0.1) : wall, at(x, top, z0), at(x, top, z1), at(x, deepStreet, z1), at(x, deepStreet, z0));
          // A roof edge and rows of windows that run to the horizon
          pen.facet(light(look, wall, 0.35), at(x, top, z0), at(x, top, z1), at(x, top + 0.24, z1), at(x, top + 0.24, z0));
          const count = 4;
          const pane = lerpColor(wall, night ? near(look, 45, 0.8) : near(look, 215, 0.3), night ? 0.5 : 0.36);
          pen.form(pane, (c) => {
            for (let y = top + 0.7 + lift * 0.3; y < deepStreet - 0.9; y += 1.3) {
              if (at(x, y, z1)[1] < -halfY - 1 || at(x, y, z1)[1] > halfY) continue;
              for (let n = 0; n < count; n++) {
                const [a, b] = [z0 + ((n + 0.26) / count) * (z1 - z0), z0 + ((n + 0.74) / count) * (z1 - z0)];
                if (night && (n * 0.618 + y * 0.37 + hue * 5) % 1 > 0.6) continue;
                c.moveTo(...at(x, y, a));
                c.lineTo(...at(x, y, b));
                c.lineTo(...at(x, y + 0.8, b));
                c.lineTo(...at(x, y + 0.8, a));
                c.closePath();
              }
            }
          }, 0);
        }
        // Empty cars and trees far below
        for (let i = 0, z = 6; z > 2; i++, z *= 0.86) {
          const [side, kind, away] = rolls(towerAt(col, 40 + i), 3);
          const edge = kind < 0.5 ? mix(0.5, 0.9, away) : mix(1.9, 2.3, away);
          const [x, y] = at(side < 0.5 ? l + edge : r - edge, deepStreet, z);
          pen.at(x, y, 1.15 / z, (spot) => {
            if (kind < 0.5) {
              spot.line(mist(things.wood, z), 0.12, [0, 0], [0, -0.5]);
              for (const [dx, dy, s] of [[-0.3, -0.7, 0.36], [0.3, -0.72, 0.34], [0, -1.0, 0.42]] as const) spot.disc(mist(things.leaf, z), dx, dy, s);
            } else {
              const paint = mist(hueAt(i), z);
              spot.flat(paint, -0.7, -0.5, 1.4, 0.36, 0.1);
              spot.flat(paint, -0.4, -0.78, 0.76, 0.34, 0.1);
              spot.flat(mist(things.paper, z), -0.3, -0.72, 0.56, 0.2, 0.05);
              for (const dx of [-0.4, 0.4]) spot.disc(mist(ink, z), dx, -0.14, 0.15);
            }
          });
        }
        // More ropes behind, thinner and paler
        for (const [i, z] of [4.6, 3.3, 2.4, 1.75].entries()) {
          const [a, b, where, who] = rolls(ropeAt(col, 90 + i), 4);
          const [ya, yb] = [mix(-2.4, 5, a) * (halfY / 4), mix(-2.4, 5, a) * (halfY / 4) + (b - 0.5) * 1.6];
          const line = mist(night ? things.paper : ink, z);
          const load = mix(0.25, 0.75, where);
          const dip = (t: number) => mix(ya, yb, t) + (t < load ? t / load : (1 - t) / (1 - load)) * 0.7 * (0.4 + sag);
          pen.line(line, 0.05 / z, at(l, dip(0), z), at(mix(l, r, load), dip(load), z), at(r, dip(1), z));
          const [px, py] = at(mix(l, r, load), dip(load), z);
          const figure = mist(who < 0.5 ? hueAt(i) : things.red, z);
          pen.at(px, py, 1.25 / z, (tiny) => {
            const low = mist(ink, z + 0.6);
            for (const dx of [-0.12, 0.12]) tiny.line(low, 0.08, [0, -0.45], [dx, 0]);
            tiny.limb(figure, [[0, -0.46], [0, -0.74]], [0.09, 0.08], 0);
            tiny.disc(low, 0, -0.92, 0.11);
            tiny.line(low, 0.035, [-0.7, -0.5], [0, -0.62], [0.7, -0.5]);
          });
        }
      });
    }

    // ── Ropes in front, from the top to the bottom. A heavy load moves the next one down.
    interface Rope {
      y0: number;
      y1: number;
      drop: (x: number) => number;
      riders: { x: number; who: Walker; mirror: boolean; dress: Dress }[];
      l: number;
    }
    const ropes = new Map<number, Rope[]>();
    const anchorsOf = new Map<number, number[]>();
    const spacing = 1.95 * ropeSpacing;
    for (const col of cols) {
      const l = offX + col * period + TOWER;
      const list: Rope[] = [];
      let y = -halfY + 1.3 + Math.max(0, halfY - 4.5) * 0.3 + slideY * 0.5 + towerAt(col, 77)() * 0.35;
      for (let row = 0; y < halfY - 0.75 || row === 0; row++) {
        const place = ropeAt(col, row);
        const [tiltRoll, countRoll] = rolls(place, 2);
        const slots = Array.from({ length: 5 }, () => rolls(place, 4));
        const wears = Array.from({ length: 5 }, () => [0, 1].map(() => outfitOf(look, forkRand(place), skyLow, ['none', 'none', 'cap', 'scarf', 'beret', 'brim'])));
        const riders: Rope['riders'] = [];
        const wanted = Math.max(1, Math.round(mix(1.6, 4.4, countRoll) * walkers));
        let x = 0.7 + slots[0][2] * 0.9;
        for (let i = 0; i < wanted; i++) {
          const index = wrap((row * 5 + col * 7 + i) * stride + Math.floor(firstWalker * WALKERS.length), WALKERS.length);
          const who = WALKERS[index];
          const spot = x + who.wide / 2;
          if (spot + who.wide / 2 > span - 0.45) break;
          riders.push({ x: spot, who, mirror: slots[i][1] < 0.45, dress: (k) => wears[i][k] });
          x = spot + who.wide / 2 + 0.25 + slots[i][3] * 0.9;
        }
        // Spread the party over the whole rope
        const spare = Math.max(0, span - 0.5 - x) * (0.3 + slots[1][2] * 0.6);
        for (const [i, rider] of riders.entries()) rider.x += (spare * (i + 0.5)) / riders.length;
        const moment = hangs(span, riders.map((rider) => ({ x: rider.x, weight: rider.who.weight })), 0.05);
        let most = 0;
        for (let t = 0; t <= span; t += 0.2) most = Math.max(most, moment(t));
        // A winch pulls the rope tighter before it hangs into the next one
        const pull = Math.max(1 / (0.2 * sag), most / (1.5 * (0.45 + sag * 0.55)));
        const drop = (t: number) => moment(t) / pull;
        list.push({ y0: y, y1: y + (tiltRoll - 0.5) * 0.5, drop, riders, l });
        y += spacing + Math.max(0, most / pull - 0.45) * 0.8;
      }
      ropes.set(col, list);
      const add = (key: number, at: number) => anchorsOf.set(key, [...(anchorsOf.get(key) ?? []), at]);
      for (const rope of list) add(col, rope.y0);
    }

    for (const col of cols) {
      const x = offX + col * period;
      if (x > halfX + 0.5 || x + TOWER < -halfX - 0.5) continue;
      const [top, roofRoll, hueRoll] = rolls(towerAt(col), 3);
      const hue = hueAt(col * 3 + Math.floor(hueRoll * 2));
      const wall = night ? toned(look, lerpColor(hue, bg, 0.2), 0.34) : toned(look, hue, single ? 0.5 : 0.56);
      const right = ropes.get(col) ?? [];
      const highest = Math.min(...right.map((rope) => rope.y0), ...(ropes.get(col - 1) ?? right).map((rope) => rope.y1));
      drawTower(pen, {
        wall,
        trim: night ? light(look, wall, 0.4) : light(look, wall, 0.76),
        roof: toned(look, hueAt(col * 3 + 2), night ? 0.42 : 0.36),
        door: toned(look, hueAt(col * 3 + 4), night ? 0.5 : 0.34),
        glass: night ? toned(look, near(look, 215, 0.2), 0.12) : toned(look, near(look, 215, 0.4), 0.3),
        lit: near(look, 45, 0.84),
      }, things, x, highest - 1.75 - top * 0.5, halfY + 1, anchorsOf.get(col) ?? [], roofRoll);
    }
    const cord = night ? light(look, near(look, 45, 0.8), 0.4) : ink;
    for (const col of cols) for (const { y0, y1, drop, riders, l } of ropes.get(col) ?? []) {
      const yAt = (x: number) => mix(y0, y1, x / span) + drop(x);
      // Landing stages with a pulley at both ends
      for (const [x, y, way] of [[l, y0, 1], [l + span, y1, -1]] as const) {
        pen.box(things.wood, way > 0 ? x - 0.86 : x - 0.3, y, 1.16, 0.12, 0.02);
        pen.line(things.wood, 0.06, [x + way * 0.24, y + 0.1], [x, y + 0.46]);
        pen.ball(things.brass, x + way * 0.3, y + 0.02, 0.1);
      }
      const points = (c: Ctx) => {
        const steps = [0.3, span - 0.3, ...riders.map((rider) => rider.x), ...Array.from({ length: 30 }, (_, i) => 0.3 + (i / 29) * (span - 0.6))].sort((a, b) => a - b);
        for (const x of steps) c.lineTo(l + x, yAt(x));
      };
      pen.stroke(deep(look, cord, night ? 0.75 : 0), 0.1, points);
      pen.stroke(night ? cord : light(look, cord, 0.4), 0.045, points);
      for (const { x, who, mirror, dress } of riders) {
        const slope = Math.atan((yAt(x + 0.3) - yAt(x - 0.3)) / 0.6);
        pen.at(l + x, yAt(x) - 0.045, 1, (spot) => who.draw(spot, dress, things), slope * 0.35, mirror);
      }
    }
    ctx.restore();
  },
};
