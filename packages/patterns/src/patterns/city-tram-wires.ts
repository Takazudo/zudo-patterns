import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'wireSize', label: 'Wire Size', min: 0.6, max: 1.6, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'crossings', label: 'Crossings', min: 0.2, max: 1, step: 0.05, defaultValue: 0.7 },
  { type: 'slider', key: 'trams', label: 'Trams', min: 0.3, max: 1, step: 0.05, defaultValue: 0.9 },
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

// ── The square, seen from above at a slant ─────────

/** The plan repeats after this many units in both directions. A person is a little less than one unit tall. */
const PLAN = 28;

const SQUASH = 0.58;

const LIFT = 0.92;

/** Heights: top of a tram, and the wire above the rails */
const ROOF = 1.22;

const WIRE = 2.05;

const GAUGE = 0.27;

/** Where a point of the plan lies in the picture */
type Spot = (x: number, y: number, z?: number) => Dot;

interface Track {
  /** Evenly spaced points for one lap */
  points: Dot[];
  length: number;
  /** One lap leads this far, always a whole number of plans */
  lap: Dot;
}

function trackOf(trace: (t: number) => Dot, lap: Dot): Track {
  const dense = Array.from({ length: 241 }, (_, i) => trace(i / 240));
  const far = [0];
  for (let i = 1; i <= 240; i++) far.push(far[i - 1] + Math.hypot(dense[i][0] - dense[i - 1][0], dense[i][1] - dense[i - 1][1]));
  const length = far[240];
  const count = Math.round(length / 0.35);
  let k = 0;
  const points = Array.from({ length: count }, (_, i): Dot => {
    const goal = (i / count) * length;
    while (far[k + 1] < goal) k++;
    return between(dense[k], dense[k + 1], (goal - far[k]) / (far[k + 1] - far[k]));
  });
  return { points, length, lap };
}

/** A place on a track, and the direction of travel */
function along({ points, length, lap }: Track, s: number): { at: Dot; dir: Dot } {
  const place = (s / length) * points.length;
  const point = (i: number): Dot => {
    const laps = Math.floor(i / points.length);
    const [x, y] = points[i - laps * points.length];
    return [x + lap[0] * laps, y + lap[1] * laps];
  };
  const i = Math.floor(place);
  const [a, b, before, after] = [point(i), point(i + 1), point(i - 1), point(i + 2)];
  const [dx, dy] = [after[0] - before[0], after[1] - before[1]];
  const far = Math.hypot(dx, dy) || 1;
  return { at: between(a, b, place - i), dir: [dx / far, dy / far] };
}

const nearPlan = (a: Dot, b: Dot) => {
  const gap = (d: number) => Math.abs(d - Math.round(d / PLAN) * PLAN);
  return Math.hypot(gap(a[0] - b[0]), gap(a[1] - b[1]));
};

// ── Trams ─────────

interface TramLook {
  main: string;
  trim: string;
  glass: string;
  stripe: number;
}

interface Section {
  track: Track;
  from: number;
  length: number;
  /** A nose at the start, at the end */
  nose: readonly [boolean, boolean];
  wear: TramLook;
  people: readonly number[];
}

const HALF = 0.56;

/** The outline of a part of a tram on the ground. It bends with the rails. */
function footprint({ track, from, length, nose }: Section, grow = 0): { right: Dot[]; left: Dot[] } {
  const steps = 5;
  const right: Dot[] = [];
  const left: Dot[] = [];
  for (let i = 0; i <= steps; i++) {
    const { at, dir } = along(track, from + (i / steps) * length);
    const slim = (nose[0] && i === 0) || (nose[1] && i === steps) ? 0.7 : 1;
    const half = HALF * slim + grow;
    right.push([at[0] - dir[1] * half, at[1] + dir[0] * half]);
    left.push([at[0] + dir[1] * half, at[1] - dir[0] * half]);
  }
  return { right, left };
}

function drawSection(pen: Pen, spot: Spot, part: Section, p: Paints) {
  const { look, ctx } = pen;
  const { wear, nose, people } = part;
  const { right, left } = footprint(part);
  const last = right.length - 1;
  const ring = [...right, ...[...left].reverse()];
  const middle = ring.reduce<Dot>((sum, q) => [sum[0] + q[0] / ring.length, sum[1] + q[1] / ring.length], [0, 0]);
  const walls = ring.flatMap((a, i) => {
    const b = ring[(i + 1) % ring.length];
    const kind = i === last ? 'end' : i === ring.length - 1 ? 'start' : 'side';
    // The wall shows when its outside looks down the picture
    const [flatA, flatB, inside] = [spot(...a), spot(...b), spot(...middle)];
    const cross = (flatB[0] - flatA[0]) * (inside[1] - flatA[1]) - (flatB[1] - flatA[1]) * (inside[0] - flatA[0]);
    const [dx, dy] = [flatB[0] - flatA[0], flatB[1] - flatA[1]];
    const outward: Dot = cross > 0 ? [dy, -dx] : [-dy, dx];
    if (outward[1] <= 0.001) return [];
    const [from, to] = flatA[0] < flatB[0] ? [a, b] : [b, a];
    return [{ from, to, kind, sunny: outward[0] < 0, index: i }];
  });
  const quad = ({ from, to }: { from: Dot; to: Dot }, t0: number, t1: number, z0: number, z1: number): Dot[] => {
    const [a, b] = [between(from, to, t0), between(from, to, t1)];
    return [spot(...a, z0), spot(...b, z0), spot(...b, z1), spot(...a, z1)];
  };
  const roof = ring.map((q) => spot(...q, ROOF));
  // One dark edge around all of it
  ctx.beginPath();
  for (const points of [roof, ...walls.map((wall) => quad(wall, 0, 1, 0.1, ROOF))]) {
    points.forEach((q, i) => (i ? ctx.lineTo(...q) : ctx.moveTo(...q)));
    ctx.closePath();
  }
  ctx.lineJoin = 'round';
  ctx.lineWidth = Math.max(0.06, 2 / pen.pixel);
  ctx.strokeStyle = deep(look, wear.main, 0.78);
  ctx.stroke();
  for (const wall of walls) {
    const face = wall.sunny ? wear.main : deep(look, wear.main, 0.2);
    const joint = (wall.kind === 'start' && !nose[0]) || (wall.kind === 'end' && !nose[1]);
    pen.facet(joint ? p.dark : face, ...quad(wall, 0, 1, 0.1, ROOF));
    if (joint) continue;
    pen.facet(p.dark, ...quad(wall, 0, 1, 0.1, 0.24));
    const second = wall.sunny ? wear.trim : deep(look, wear.trim, 0.2);
    if (wear.stripe === 0) pen.facet(second, ...quad(wall, 0, 1, 0.24, 0.5));
    else if (wear.stripe === 1) pen.facet(second, ...quad(wall, 0, 1, 0.36, 0.46));
    else pen.facet(second, ...quad(wall, 0, 1, 1.08, ROOF));
    const door = wall.kind === 'side' && (wall.index === 1 || wall.index === 8);
    const glass = wall.sunny ? wear.glass : deep(look, wear.glass, 0.16);
    if (door) {
      for (const [t0, t1] of [[0.08, 0.47], [0.53, 0.92]]) pen.facet(glass, ...quad(wall, t0, t1, 0.28, 1.04));
    } else pen.facet(glass, ...quad(wall, wall.kind === 'side' ? 0.09 : 0.08, 0.92, 0.56, 1.04));
    if (pen.pixel < 26) continue;
    const roll = people[wall.index];
    if (roll < 0.62 || wall.kind !== 'side') {
      const [x, y] = spot(...between(wall.from, wall.to, 0.5), 0.72);
      const pane = quad(wall, 0.09, 0.92, 0.6, 1.04);
      pen.clip((c) => pane.forEach((q) => c.lineTo(...q)), () => {
        pen.disc(pick(look.hairs, (roll * 7) % 1), x - 0.01, y - 0.045, 0.115, 0.11);
        pen.disc(pick(look.skins, (roll * 5) % 1), x + 0.02, y, 0.09, 0.09);
      });
    }
    if (wall.kind !== 'side') for (const t of [0.22, 0.78]) pen.disc(p.glow, ...spot(...between(wall.from, wall.to, t), 0.4), 0.06);
  }
  pen.poly(light(look, wear.main, 0.34), roof, 0);
  const inner = footprint(part, -0.16);
  pen.poly(light(look, wear.main, 0.12), [...inner.right, ...inner.left.reverse()].map((q) => spot(...q, ROOF)), 0);
}

function pantograph(pen: Pen, spot: Spot, track: Track, s: number, color: string) {
  const { at: [x, y], dir: [dx, dy] } = along(track, s);
  const on = (a: number, b: number, z: number) => spot(x + dx * a - dy * b, y + dy * a + dx * b, z);
  for (const b of [-0.16, 0.16]) pen.line(color, 0.045, on(-0.3, b, ROOF), on(0.24, b, (ROOF + WIRE) / 2), on(-0.06, b, WIRE));
  pen.line(color, 0.07, on(-0.06, -0.34, WIRE), on(-0.06, 0.34, WIRE));
}

// ── Life on the square ─────────

type Figure = (pen: Pen, wear: Outfit, p: Paints, roll: number) => void;

const stand = (hands: Pose['hands'], more: Partial<Pose> = {}): Pose => ({ hip: [0, -0.45], neck: [0.01, -0.77], hands, feet: [[-0.08, 0], [0.09, 0]], ...more });

const WALK = stand([[-0.2, -0.48], [0.22, -0.5]], { feet: [[-0.2, -0.02], [0.2, 0]], arms: [-1, 1] });

const balloon = (pen: Pen, color: string, x: number, y: number, from: Dot) => {
  pen.line(pen.look.ink, 0.018, from, [x, y + 0.2]);
  pen.ball(color, x, y, 0.17, 0.2);
};

function bicycle(pen: Pen, wear: Outfit, p: Paints) {
  for (const x of [-0.42, 0.42]) {
    pen.ctx.lineWidth = 0.05;
    pen.arc(p.dark, 0.06, x, -0.25, 0.23, 0, TAU);
  }
  const frame = distinct(p.stone, [p.red, p.gold], 60);
  tube(pen, frame, 0.04, [[-0.42, -0.25], [-0.16, -0.56], [0.28, -0.56], [0.0, -0.26], [-0.42, -0.25]]);
  tube(pen, frame, 0.04, [[0.42, -0.25], [0.26, -0.7], [0.34, -0.72]]);
  drawPerson(pen, { ...wear, dress: 'trousers' }, { hip: [-0.14, -0.62], neck: [0.0, -0.93], hands: [[0.3, -0.72], [0.32, -0.74]], feet: [[0.06, -0.2], [-0.2, 0]], legs: [-1, -1] });
}

const FIGURES: readonly Figure[] = [
  (pen, wear) => drawPerson(pen, wear, WALK),
  (pen, wear, p) => { // Takes the dog out
    pen.at(0.62, 0, 0.44, (dog) => drawDog(dog, lerpColor(p.wood, pen.look.pale, 0.3), p.dark, p.red));
    pen.curve(p.dark, 0.025, [[0.22, -0.5], [0.44, -0.46], [0.76, -0.3]]);
    drawPerson(pen, wear, WALK);
  },
  (pen, wear, p, roll) => { // With a balloon
    balloon(pen, roll < 0.5 ? p.red : p.gold, 0.3, -1.36, [0.2, -0.86]);
    drawPerson(pen, wear, stand([[-0.12, -0.42], [0.2, -0.86]]));
  },
  bicycle,
  (pen, wear, p) => { // Plays for the pigeons
    drawPerson(pen, { ...wear, cap: 'brim' }, stand([[0.1, -0.56], [0.24, -0.48]], { mood: 'sing' }), (q) => {
      for (let i = 0; i < 5; i++) q.box(i % 2 ? p.red : p.paper, -0.04 + i * 0.065, -0.64, 0.07, 0.26, 0.01);
    });
  },
  (pen, wear, p) => { // Two chat over their shopping
    pen.at(-0.24, 0, 1, (one) => drawPerson(one, wear, stand([[0.14, -0.6], [0.06, -0.42]])));
    pen.at(0.32, 0, 0.98, (one) => drawPerson(one, { ...wear, top: p.gold, low: p.plum, style: 1, cap: 'none' }, stand([[0.12, -0.44], [0.2, -0.72]]), (q) => {
      q.box(p.red, 0.03, -0.42, 0.18, 0.2, 0.02);
    }), 0, true);
  },
  (pen, wear, p) => { // Late, with a cello
    pen.at(-0.16, -0.62, 1, (cello) => {
      cello.limb(p.wood, [[0, -0.28], [0, -0.62]], [0.035, 0.03]);
      cello.blob(p.red, [[0, -0.32], [0.16, -0.22], [0.1, 0], [0.22, 0.22], [0, 0.36], [-0.22, 0.22], [-0.1, 0], [-0.16, -0.22]]);
    }, -0.5);
    drawPerson(pen, wear, stand([[0.02, -0.5], [0.28, -0.62]], { feet: [[-0.26, -0.04], [0.24, 0]], hip: [0, -0.44], neck: [0.06, -0.76], mood: 'wow' }));
  },
  (pen, wear, p) => { // Waves at the driver
    drawPerson(pen, wear, stand([[-0.14, -0.42], [0.18, -1.08]], { mood: 'sing' }), (q) => q.poly(p.paper, [[0.12, -1.08], [0.34, -1.2], [0.3, -1.02]]));
  },
];

/** The wedding goes over the rails in a row */
const WEDDING: readonly Figure[] = [
  (pen, wear, p) => drawPerson(pen, { ...wear, dress: 'skirt', cap: 'none', top: p.pink, low: p.pink }, stand([[0.12, -0.5], [0.24, -0.6]]), (q) => {
    for (const [x, y] of [[0.22, -0.7], [0.3, -0.66], [0.28, -0.74]]) q.ball(p.red, x, y, 0.045, 0.045, 0, 0.012);
  }),
  (pen, wear, p) => drawPerson(pen, { ...wear, cap: 'topper', hat: p.dark, top: p.dark, low: p.dark, trim: p.paper, dress: 'trousers', striped: false }, stand([[-0.24, -0.56], [0.14, -0.44]])),
  (pen, wear, p) => {
    drawPerson(pen, { ...wear, cap: 'none', style: 2, dress: 'robe', top: p.paper, low: p.paper, trim: p.gold }, stand([[-0.08, -0.5], [0.2, -0.6]]), (q) => {
      for (const [x, y, color] of [[0.18, -0.7, p.red], [0.26, -0.66, p.gold], [0.24, -0.75, p.pink]] as const) q.ball(color, x, y, 0.055, 0.055, 0, 0.012);
    });
    pen.form(withAlpha(p.paper, 0.86), (c) => {
      c.moveTo(-0.02, -1.02);
      c.bezierCurveTo(-0.34, -0.9, -0.36, -0.3, -0.9, -0.02);
      c.quadraticCurveTo(-0.4, 0.02, -0.14, -0.1);
      c.quadraticCurveTo(-0.12, -0.7, -0.02, -1.02);
    }, 0.014);
  },
  (pen, wear, p) => {
    drawPerson(pen, { ...wear, cap: 'straw', hat: p.gold }, stand([[-0.24, -0.6], [0.2, -0.94]], { mood: 'sing' }));
    for (const [x, y] of [[0.3, -1.1], [0.42, -0.98], [0.22, -1.24], [0.48, -1.16]]) pen.disc(p.gold, x, y, 0.03);
  },
];

type Thing = (pen: Pen, p: Paints, roll: number) => void;

const THINGS: readonly Thing[] = [
  (pen, p) => { // Round tree
    tube(pen, p.wood, 0.12, [[0, 0], [0, -0.7]]);
    pen.ball(p.leaf, 0, -1.2, 0.62, 0.66);
    pen.disc(light(pen.look, p.leaf, 0.22), -0.16, -1.36, 0.34, 0.32);
    for (const [x, y] of [[0.3, -1.0], [0.12, -1.52], [-0.34, -1.02], [0.36, -1.32]]) pen.disc(deep(pen.look, p.leaf, 0.24), x, y, 0.07, 0.05);
  },
  (pen, p, roll) => { // Café table under a parasol
    const cloth = roll < 0.5 ? p.red : p.blue;
    for (const x of [-0.56, 0.56]) {
      pen.ball(p.gold, x, -0.3, 0.17, 0.08);
      for (const dx of [-0.1, 0.1]) pen.line(p.dark, 0.035, [x + dx, -0.26], [x + dx, 0]);
    }
    pen.line(p.dark, 0.05, [0, 0], [0, -0.4]);
    pen.ball(p.paper, 0, -0.44, 0.38, 0.16);
    pen.disc(p.red, -0.12, -0.47, 0.06, 0.035);
    tube(pen, p.wood, 0.05, [[0, -0.46], [0, -1.24]]);
    const canopy = Array.from({ length: 9 }, (_, i): Dot => [Math.cos((i / 8) * Math.PI) * -0.82, -1.0 + Math.sin((i / 8) * Math.PI) * 0.22]);
    pen.poly(cloth, [...canopy, [0, -1.56]]);
    for (let i = 0; i < 8; i += 2) pen.facet(p.paper, canopy[i], canopy[i + 1], [0, -1.56]);
  },
  (pen, p) => { // Kiosk with fruit
    pen.box(p.leaf, -0.6, -0.95, 1.2, 0.95, 0.03);
    pen.flat(p.glow, -0.48, -0.88, 0.96, 0.44);
    for (let i = 0; i < 6; i++) pen.disc([p.red, p.gold, p.plum][i % 3], -0.4 + i * 0.16, -0.46, 0.08);
    pen.box(p.wood, -0.66, -0.42, 1.32, 0.1, 0.02);
    for (let i = 0; i < 6; i++) pen.form(i % 2 ? p.paper : p.red, (c) => {
      c.moveTo(-0.5 + i * 0.167, -1.22);
      c.lineTo(-0.5 + (i + 1) * 0.167, -1.22);
      c.lineTo(-0.72 + (i + 1) * 0.24, -0.92);
      c.quadraticCurveTo(-0.72 + (i + 0.5) * 0.24, -0.8, -0.72 + i * 0.24, -0.92);
      c.closePath();
    }, 0.02);
  },
  (pen, p) => { // Fountain
    pen.ball(p.stone, 0, -0.14, 0.92, 0.4);
    pen.box(p.stone, -0.92, -0.2, 1.84, 0.1, 0.04, 0);
    pen.ball(p.stone, 0, -0.24, 0.92, 0.4);
    pen.disc(light(pen.look, p.blue, 0.42), 0, -0.24, 0.78, 0.31);
    tube(pen, p.stone, 0.14, [[0, -0.24], [0, -0.8]]);
    pen.ball(p.stone, 0, -0.82, 0.34, 0.13);
    for (const side of [-1, 1]) for (const far of [0.24, 0.5]) pen.curve(light(pen.look, p.blue, 0.75), 0.05, [[0, -0.9], [side * far * 0.55, -1.26 + far * 0.3], [side * far, -0.36]]);
  },
  (pen, p, roll) => { // Flower tub
    pen.poly(p.stone, [[-0.42, -0.32], [0.42, -0.32], [0.32, 0], [-0.32, 0]]);
    for (let i = 0; i < 9; i++) {
      const [x, y] = [-0.38 + (i % 5) * 0.19 + (i > 4 ? 0.09 : 0), i > 4 ? -0.54 : -0.36];
      pen.disc(p.leaf, x, y + 0.06, 0.13, 0.1);
      pen.ball((i + Math.floor(roll * 3)) % 3 ? p.pink : p.gold, x, y - 0.04, 0.085, 0.08, 0, 0.014);
    }
  },
  (pen, p) => { // Bench with a pigeon
    for (const x of [-0.5, 0.5]) pen.line(p.dark, 0.06, [x, 0], [x, -0.7]);
    for (const y of [-0.66, -0.5]) pen.box(p.wood, -0.62, y, 1.24, 0.1, 0.03);
    pen.box(light(pen.look, p.wood, 0.14), -0.64, -0.34, 1.28, 0.13, 0.03);
    pen.at(0.26, -0.34, 0.4, (bird) => birdOf(bird, 'pigeon', p));
  },
];

interface Standing {
  /** Order from the back to the front */
  depth: number;
  draw: () => void;
}

// scheme-mode: semantic
export const cityTramWires: PatternGenerator = {
  name: 'city-tram-wires',
  displayName: 'City Tram Wires',
  description: 'A city square under a net of tram wires: long trams bend through curves and crossings, a wedding walks over the rails, a cyclist waits, a man on a tower car mends the wire and pigeons sit where the current runs.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const wireSize = getParam(options, paramDefs, 'wireSize');
    const crossings = getParam(options, paramDefs, 'crossings');
    const trams = getParam(options, paramDefs, 'trams');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const p = paintsOf(look);
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.112, 19);
    const plan = forkRand(rand);
    const itemAt = forkPlaces(rand);
    const [turnRoll, slideX, slideY, firstHue, ...bends] = rolls(plan, 40);
    const angle = (turnRoll < 0.5 ? -1 : 1) * (0.3 + (turnRoll * 7 % 1) * 0.3);
    const [cos, sin] = [Math.cos(angle), Math.sin(angle)];

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const pen = new Pen(ctx, look, unit, 0.026);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const [homeX, homeY] = [slideX * PLAN, slideY * PLAN];
    const seen = (q: Dot, r: number) => Math.abs(q[0]) < halfX + r && Math.abs(q[1]) < halfY + r;

    // ── The lines of the network
    const tracks: Track[] = [];
    for (let k = 0; k < 3; k++) {
      const [bow, phase] = [1.3 + bends[k] * 1.3, bends[k + 3]];
      const y0 = (k + 0.5) * (PLAN / 3);
      tracks.push(trackOf((t) => [t * PLAN, y0 + Math.sin((t + phase) * TAU * 2) * bow], [PLAN, 0]));
    }
    for (let k = 0; k < 2; k++) {
      const [bow, phase] = [1.5 + bends[k + 6] * 1.6, bends[k + 9]];
      const x0 = (k + 0.5) * (PLAN / 2);
      tracks.push(trackOf((t) => [x0 + Math.sin((t + phase) * TAU * 2) * bow, t * PLAN], [0, PLAN]));
    }
    // Loops where a line turns round
    const loops = Array.from({ length: 6 }, (_, k): Dot => [((k % 2) + 0.02 + bends[k + 12] * 0.12) * (PLAN / 2), Math.floor(k / 2) * (PLAN / 3) + 1.2 * (bends[k + 18] - 0.5)]);
    const order = [0, 3, 4, 1, 2, 5];
    const lawns: Dot[] = [];
    order.slice(0, Math.round(1 + crossings * 5)).forEach((k) => {
      const [x, y] = loops[k];
      const r = 3.1 + bends[k + 24] * 0.7;
      lawns.push([x, y]);
      tracks.push(trackOf((t) => [x + Math.cos(t * TAU) * r, y + Math.sin(t * TAU) * r * (0.92 + bends[k + 30] * 0.14)], [0, 0]));
    });
    const spots = tracks.flatMap((track) => track.points);
    const clearance = (q: Dot) => spots.reduce((least, other) => Math.min(least, nearPlan(q, other)), 99);

    // ── What runs on it. The first two are the wedding and the tower car.
    interface Ride { track: Track; from: number; length: number; what: 'tram' | 'wedding' | 'tower'; id: number }
    const all: Ride[] = [];
    const taken: Dot[] = [];
    for (let k = 0; k < 170; k++) {
      const [which, start, size] = rolls(itemAt(k, 1), 3);
      const what = k < 14 && !all.some((ride) => ride.what === 'wedding') ? 'wedding' : k < 30 && all.filter((ride) => ride.what === 'tower').length < 2 ? 'tower' : 'tram';
      const track = what === 'wedding' ? tracks[Math.floor(which * 3)] : tracks[Math.floor(which * tracks.length)];
      const length = what === 'wedding' ? 2.4 : what === 'tower' ? 2 : 4 + size * 2;
      const from = start * track.length;
      const body = Array.from({ length: Math.ceil(length / 0.7) + 3 }, (_, i) => along(track, from + (i - 1) * 0.7).at);
      if (body.some((q) => taken.some((other) => nearPlan(q, other) < 1.62))) continue;
      taken.push(...body);
      all.push({ track, from, length, what, id: k });
    }
    // The plan is filled first, so that the control always has something to take away
    const rides = all.slice(0, Math.round(2 + (all.length - 2) * Math.min(1, trams * 1.12)));

    // ── Trees, tables and people on the islands
    interface Place { at: Dot; kind: number; id: number; thing: boolean }
    const places: Place[] = [];
    for (let k = 0; k < 400; k++) {
      const [x, y, kind] = rolls(itemAt(k, 2), 3);
      const at: Dot = [x * PLAN, y * PLAN];
      const thing = k < 130;
      const room = clearance(at);
      if (room < (thing ? 1.35 : 0.9) || places.some((other) => nearPlan(at, other.at) < (thing && other.thing ? 1.9 : 1.05))) continue;
      places.push({ at, kind, id: k, thing });
    }
    // Masts for the wires stand where there is most room
    const masts: Dot[] = [];
    for (let k = 0; k < 120; k++) {
      const [x, y] = rolls(itemAt(k, 3), 2);
      const at: Dot = [x * PLAN, y * PLAN];
      if (clearance(at) < 0.95 || masts.some((other) => nearPlan(at, other) < 5.2)) continue;
      masts.push(at);
    }

    // ── Colours
    const ground = night ? toned(look, lerpColor(bg, p.blue, 0.4), 0.17) : lerpColor(bg, single ? ink : p.gold, single ? 0.06 : 0.22);
    const slab = night ? lerpColor(ground, pale, 0.07) : lerpColor(ground, pale, 0.5);
    const bed = night ? toned(look, lerpColor(bg, pale, 0.3), 0.32) : lerpColor(ink, pale, single ? 0.72 : 0.62);
    const rail = night ? lerpColor(bed, pale, 0.55) : lerpColor(bed, ink, 0.5);
    const wire = night ? lerpColor(pale, p.gold, single ? 0 : 0.3) : lerpColor(ink, bg, 0.04);
    const halo = night ? toned(look, ground, 0.06) : lerpColor(pale, ground, 0.3);
    const colors = look.brights;
    const shadow = withAlpha(ink, night ? 0.5 : 0.24);

    // The part of the plan that shows
    const corners = [[-halfX, -halfY], [halfX, -halfY], [halfX, halfY], [-halfX, halfY]].map(([x, y]): Dot => {
      const v = y / SQUASH;
      return [x * cos + v * sin + homeX, -x * sin + v * cos + homeY];
    });
    const reach = (k: 0 | 1, more: number): Dot => [Math.min(...corners.map((q) => q[k])) - more, Math.max(...corners.map((q) => q[k])) + more];
    const [x0, x1] = reach(0, 1);
    const [y0, y1] = reach(1, 1);
    const copies: Dot[] = [];
    for (let j = Math.floor((y0 - 6) / PLAN); j <= Math.floor((y1 + 6) / PLAN); j++) for (let i = Math.floor((x0 - 6) / PLAN); i <= Math.floor((x1 + 6) / PLAN); i++) copies.push([i * PLAN, j * PLAN]);
    const spotIn = ([ox, oy]: Dot): Spot => (x, y, z = 0) => {
      const [u, v] = [x + ox - homeX, y + oy - homeY];
      return [u * cos - v * sin, (u * sin + v * cos) * SQUASH - z * LIFT];
    };
    // A tall or wide frame crosses the turned plan in a thin strip, so most copies never show
    const wideTile = (PLAN / 2) * (Math.abs(cos) + Math.abs(sin));
    const shown = copies.filter((copy) => {
      const [x, y] = spotIn(copy)(PLAN / 2, PLAN / 2);
      return Math.abs(x) < halfX + wideTile + 6 && Math.abs(y) < halfY + wideTile * SQUASH + 7;
    });
    const flatSpot = spotIn([0, 0]);

    // ── The ground, drawn in its own plane
    pen.flat(ground, -halfX - 1, -halfY - 1, halfX * 2 + 2, halfY * 2 + 2);
    ctx.save();
    ctx.transform(cos, sin * SQUASH, -sin, cos * SQUASH, 0, 0);
    ctx.translate(-homeX, -homeY);
    const step = PLAN / 20;
    ctx.fillStyle = slab;
    for (let j = Math.floor(y0 / step); j * step < y1; j++) for (let i = Math.floor(x0 / step); i * step < x1; i++) {
      if (wrap(i + j, 2) || !seen(flatSpot((i + 0.5) * step, (j + 0.5) * step), step)) continue;
      ctx.fillRect(i * step, j * step, step, step);
    }
    const paths = new Map(tracks.map((track) => {
      const count = track.points.length;
      return [track, Array.from({ length: count + 1 }, (_, i) => along(track, (i / count) * track.length))] as const;
    }));
    const lines = (offset: number) => {
      ctx.beginPath();
      for (const [ox, oy] of shown) for (const track of tracks) {
        const steps = paths.get(track) ?? [];
        for (const [i, { at, dir }] of steps.entries()) {
          const [x, y] = [at[0] + ox - dir[1] * offset, at[1] + oy + dir[0] * offset];
          if (i) ctx.lineTo(x, y);
          else ctx.moveTo(x, y);
        }
      }
    };
    // Lawns inside the loops
    const lawn = night ? toned(look, p.leaf, 0.3) : lerpColor(p.leaf, pale, single ? 0.62 : 0.5);
    for (const [ox, oy] of shown) for (const [x, y] of lawns) for (const [r, color] of [[3, lawn], [2.1, lerpColor(lawn, pale, 0.22)], [1.2, lawn]] as const) {
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.arc(x + ox, y + oy, r, 0, TAU);
      ctx.fill();
    }
    ctx.lineJoin = 'round';
    ctx.lineCap = 'butt';
    lines(0);
    for (const [w, color] of [[1.5, deep(look, bed, 0.4)], [1.38, bed]] as const) {
      ctx.lineWidth = w;
      ctx.strokeStyle = color;
      ctx.stroke();
    }
    // Stripes where people walk over the rails
    const zebra = (ox: number, oy: number, track: Track, s: number, wide: number) => {
      const { at, dir } = along(track, s);
      ctx.save();
      ctx.translate(at[0] + ox, at[1] + oy);
      ctx.rotate(Math.atan2(dir[1], dir[0]));
      ctx.fillStyle = lerpColor(bed, pale, 0.72);
      for (let k = -2; k < 3; k++) ctx.fillRect(-wide / 2, k * 0.27 - 0.07, wide, 0.14);
      ctx.restore();
    };
    for (const [ox, oy] of shown) {
      for (const { what, track, from, length } of rides) if (what === 'wedding') zebra(ox, oy, track, from + length / 2, 1.6);
      tracks.slice(0, 5).forEach((track, k) => zebra(ox, oy, track, bends[k + 20] * track.length, 1.1));
    }
    for (const side of [-1, 1]) {
      lines(side * GAUGE);
      ctx.lineWidth = Math.max(0.07, 1 / unit);
      ctx.strokeStyle = rail;
      ctx.stroke();
    }
    // Shadows
    ctx.fillStyle = shadow;
    for (const [ox, oy] of shown) {
      const spot = spotIn([ox, oy]);
      for (const { what, track, from, length } of rides) if (what !== 'wedding' && seen(spot(...along(track, from + length / 2).at), length + 2)) {
        const { right, left } = footprint({ track, from: from - 0.1, length: length + 0.1, nose: [true, true], wear: { main: '', trim: '', glass: '', stripe: 0 }, people: [] }, 0.05);
        ctx.beginPath();
        for (const [x, y] of [...right, ...left.reverse()]) ctx.lineTo(x + ox + 0.4 * cos + 0.3 * sin, y + oy - 0.4 * sin + 0.3 * cos);
        ctx.fill();
      }
      for (const { at, thing } of places) {
        if (!seen(spot(...at), 2)) continue;
        ctx.beginPath();
        ctx.arc(at[0] + ox + 0.16 * cos, at[1] + oy - 0.16 * sin, thing ? 0.62 : 0.3, 0, TAU);
        ctx.fill();
      }
    }
    ctx.restore();

    // ── Everything that stands, from the back to the front
    const standing: Standing[] = [];
    const small = unit < 13;
    for (const copy of shown) {
      const spot = spotIn(copy);
      const add = (at: Dot, r: number, draw: (x: number, y: number) => void, nearer = 0) => {
        const [x, y] = spot(...at);
        if (seen([x, y - 0.8], r)) standing.push({ depth: y + nearer, draw: () => draw(x, y) });
      };
      for (const ride of rides) {
        const { track, from, length, what, id } = ride;
        if (!seen(spot(...along(track, from + length / 2).at), length + 2)) continue;
        const [hueRoll, trimRoll, stripe, ...more] = rolls(itemAt(id, 4), 60);
        const main = toned(look, colors[wrap(id + Math.floor(firstHue * 7), colors.length)], night ? 0.6 : single ? 0.34 : 0.47);
        const trim = distinct(main, [pick([p.paper, p.gold, p.red, p.blue], trimRoll), p.paper, p.gold], 100);
        const wear: TramLook = { main: what === 'tower' ? p.gold : main, trim: what === 'tower' ? p.dark : trim, glass: night ? p.glow : light(look, p.blue, 0.72), stripe: Math.floor(stripe * 3) };
        if (what === 'wedding') {
          const { at, dir } = along(track, from + length / 2);
          const flip = spot(at[0] - dir[1], at[1] + dir[0])[0] < spot(...at)[0] ? -1 : 1;
          WEDDING.forEach((figure, k) => {
            const far = (1.35 - k * 0.92) * flip;
            const dress = outfitOf(look, itemAt(id, 5, k), bed, ['none', 'none', 'brim']);
            add([at[0] - dir[1] * far, at[1] + dir[0] * far], 1, (x, y) => pen.at(x, y, 0.92, (body) => figure(body, dress, p, hueRoll)));
          });
          continue;
        }
        const count = what === 'tower' ? 1 : 3;
        const long = length / count;
        for (let j = 0; j < count; j++) {
          const part: Section = { track, from: from + j * long + (j ? 0.06 : 0), length: long - (j ? 0.06 : 0), nose: [j === 0, j === count - 1], wear, people: more.slice(j * 14, j * 14 + 14) };
          const middle = along(track, part.from + long / 2).at;
          add(middle, long, () => {
            drawSection(pen, spot, part, p);
            if (what === 'tram' && j === 1) pantograph(pen, spot, track, part.from + long / 2, wire);
            if (what === 'tower') { // A platform under the wire
              const [px, py] = spot(...middle, ROOF);
              for (const side of [-1, 1]) tube(pen, p.dark, 0.05, [[px + side * 0.36, py + 0.06], [px - side * 0.3, py - 0.42]]);
              pen.box(p.red, px - 0.46, py - 0.5, 0.92, 0.12, 0.03);
              const worker = outfitOf(look, itemAt(id, 6), ground, ['helmet']);
              if (!small) pen.at(px - 0.06, py - 0.5, 0.86, (body) => drawPerson(body, { ...worker, hat: p.gold, dress: 'trousers' }, stand([[0.24, -1.0], [0.3, -0.9]], { nod: -0.3 }), (q) => tube(q, p.metal, 0.05, [[0.2, -0.86], [0.38, -1.08]])));
              for (const side of [-1, 1]) pen.line(p.red, 0.04, [px + side * 0.44, py - 0.5], [px + side * 0.44, py - 0.82]);
              pen.line(p.red, 0.04, [px - 0.44, py - 0.8], [px + 0.44, py - 0.8]);
              for (let n = 0; n < 5; n++) pen.line(p.gold, 0.035, [px + 0.36, py - 1.18], [px + 0.36 + Math.cos(n * 1.25) * 0.24, py - 1.18 + Math.sin(n * 1.25) * 0.24]);
            }
          });
        }
      }
      for (const { at, kind, id, thing } of places) add(at, 1.3, (x, y) => {
        const [way, roll] = rolls(itemAt(id, 7), 2);
        const wear = outfitOf(look, itemAt(id, 8), ground, ['none', 'none', 'cap', 'scarf', 'brim', 'turban', 'beret', 'straw']);
        if (thing) pen.at(x, y, 1, (item) => THINGS[pick([0, 1, 4, 2, 0, 5, 1, 4, 0, 3], (kind + wrap(id, 5)) / 5)](item, p, roll), 0, way < 0.5);
        else pen.at(x, y, 0.9 * (way > 0.86 ? 0.74 : 1) * (small ? 1.15 : 1), (body) => FIGURES[wrap(id * 3 + Math.floor(kind * 3), FIGURES.length)](body, wear, p, roll), 0, way * 10 % 1 < 0.5);
      });
      for (const at of masts) add(at, 3.4, (x, y) => {
        tube(pen, night ? p.metal : p.dark, 0.11, [[x, y], [x, y - (WIRE + 0.5) * LIFT]]);
        pen.box(night ? p.metal : p.dark, x - 0.15, y - 0.18, 0.3, 0.2, 0.05);
      });
    }
    standing.sort((a, b) => a.depth - b.depth);
    for (const { draw } of standing) draw();

    // ── The net of wires on top
    const thick = 0.052 * wireSize;
    const strung = (w: number, trace: (c: Ctx) => void) => {
      pen.stroke(withAlpha(halo, 0.9), Math.max(w * 2.3, w + 1.6 / unit), trace);
      pen.stroke(wire, Math.max(w, 1 / unit), trace);
    };
    for (const copy of shown) {
      const spot = spotIn(copy);
      const holds: [Dot, Dot][] = [];
      const stars = masts.filter((at) => seen(spot(...at, WIRE), 5));
      for (const at of stars) { // Each mast holds the lines around it like a star
        const near0 = spots.map((q): Dot => {
          const [dx, dy] = [q[0] - at[0], q[1] - at[1]];
          return [at[0] + dx - Math.round(dx / PLAN) * PLAN, at[1] + dy - Math.round(dy / PLAN) * PLAN];
        }).map((q) => ({ q, far: Math.hypot(q[0] - at[0], q[1] - at[1]), turn: Math.atan2(q[1] - at[1], q[0] - at[0]) }))
          .filter(({ far }) => far < 5.4).sort((a, b) => a.far - b.far);
        const used: number[] = [];
        for (const { q, turn } of near0) {
          if (used.length > 8 || used.some((other) => Math.abs(Math.atan2(Math.sin(other - turn), Math.cos(other - turn))) < 0.6)) continue;
          used.push(turn);
          holds.push([at, q]);
        }
      }
      strung(thick * 0.72, (c) => {
        for (const [a, b] of holds) {
          c.moveTo(...spot(...a, WIRE + 0.42));
          c.lineTo(...spot(...b, WIRE));
        }
      });
      strung(thick, (c) => {
        for (const steps of paths.values()) for (const [i, { at }] of steps.entries()) {
          if (i) c.lineTo(...spot(...at, WIRE));
          else c.moveTo(...spot(...at, WIRE));
        }
      });
      for (const [a, b] of holds) {
        const [end, bead] = [spot(...b, WIRE), spot(...between(a, b, 0.72), WIRE + 0.12)];
        if (!seen(end, 1)) continue;
        pen.ball(p.gold, ...bead, 0.075 * wireSize, 0.075 * wireSize, 0, 0.02);
        pen.disc(wire, ...end, 0.07 * wireSize);
      }
      for (const [k, at] of stars.entries()) {
        const [x, y] = spot(...at, WIRE + 0.42);
        pen.stroke(halo, 0.2 * wireSize, (c) => c.arc(x, y, 0.23 * wireSize, 0, TAU));
        pen.stroke(p.red, 0.1 * wireSize, (c) => c.arc(x, y, 0.23 * wireSize, 0, TAU));
        pen.disc(p.gold, x, y, 0.1 * wireSize);
        if (small) continue;
        // Pigeons
        const mine = holds.filter(([from]) => from === at);
        const own = rolls(itemAt(k, 9), 12);
        mine.forEach(([a, b], n) => {
          if (own[n] > 0.5) return;
          for (const t of own[n] < 0.2 ? [0.3, 0.46] : [0.36]) {
            const [px, py] = spot(...between(a, b, t), WIRE + 0.42 * (1 - t));
            pen.at(px, py, 0.46, (bird) => birdOf(bird, own[n + 1] < 0.8 ? 'pigeon' : 'crow', p, own[n + 1] < 0.3 ? 'sleep' : 'calm'), 0, own[n + 2] < 0.5);
          }
        });
      }
    }
    ctx.restore();
  },
};
