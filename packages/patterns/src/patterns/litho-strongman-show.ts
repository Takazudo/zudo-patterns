import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getOversampleScale, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'figureSize', label: 'Figure Size', min: 0.75, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'crayonGrain', label: 'Crayon Grain', min: 0, max: 1, step: 0.05, defaultValue: 0.55 },
  { type: 'slider', key: 'feats', label: 'Number of Feats', min: 4, max: 11, step: 1, defaultValue: 11 },
  granularityParam({ min: 0.75 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const wrap = (value: number, count: number) => ((value % count) + count) % count;
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const between = (a: Dot, b: Dot, t: number): Dot => [mix(a[0], b[0], t), mix(a[1], b[1], t)];
const polar = (r: number, angle: number, x = 0, y = 0): Dot => [x + Math.cos(angle) * r, y + Math.sin(angle) * r];
const lightness = (color: string) => contrastRatio(color, '#000000');

/**
 * Pixels per drawing unit, when a unit is `share` of the picture's short side.
 * Things shrink more slowly than the granularity grows and hardly below `smallest`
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
  const night = lightness(bg) < contrastRatio(bg, '#ffffff');
  const tones = (steps: readonly number[]) => steps.map((by) => lerpColor(ink, pale, by));
  return {
    bg,
    ink,
    pale,
    brights: single ? tones([0.62, 0.34, 0.8]) : strong,
    single,
    night,
    skins: warm ? ['#f2c6a4', '#c98c61', '#8f5c40', '#e5ae86', '#7d4e37'] : tones([0.98, 0.72, 0.86]),
    hairs: warm ? ['#3a2a24', '#6b4027', '#26211f', '#b06a35', '#d9a24e'] : tones(night ? [0.3, 0.46, 0.22] : [0.08, 0.3, 0.02]),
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

/** How far two colours lie from each other, 0 to 441 */
function apart(one: string, other: string): number {
  const [a, b] = [hexToRgb(one), hexToRgb(other)];
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

/** The first colour that is easy to tell from `base`, by hue or by brightness */
const distinct = (base: string, candidates: readonly string[], far = 105): string => candidates.find((color) => apart(base, color) >= far) ?? contrastingColor(base, candidates);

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

/** Where a limb bends so that both of its parts keep their length */
function elbow(from: Dot, to: Dot, upper: number, lower: number, side: number): Dot {
  const [dx, dy] = [to[0] - from[0], to[1] - from[1]];
  const far = Math.max(0.001, Math.hypot(dx, dy));
  const reach = Math.min(far, (upper + lower) * 0.999);
  const along = (upper * upper - lower * lower + reach * reach) / (2 * reach);
  const out = Math.sqrt(Math.max(0, upper * upper - along * along)) * side;
  return [from[0] + (dx * along - dy * out) / far, from[1] + (dy * along + dx * out) / far];
}

// ── People, one unit tall, feet at y = 0 ─────────

interface Wear {
  skin: string;
  hair: string;
  top: string;
  low: string;
  trim: string;
  shoe: string;
  /** Hair: 0 short, 1 bun, 2 long, 3 tails, 4 curls, 5 bob, 6 bald with a fringe of hair, 7 side parting, 8 quiff, 9 plait */
  style: number;
  /** 0 none, 1 moustache, 2 full */
  beard: number;
  cut: 'trousers' | 'skirt' | 'dress' | 'coat';
  /** 0 plain, 1 stripes, 2 dots, 3 a deep neckline in another colour, 4 one broad stripe, 5 diamonds */
  cloth: number;
  /** Width of the body, 1 is slim */
  wide: number;
  child: boolean;
  specs: boolean;
}

/** Clothes that stand out from the skin and from what lies behind */
function wearOf(look: Look, rand: Rand, behind: string, colors: readonly string[] = look.brights): Wear {
  const own = rolls(rand, 17);
  const { pale, ink } = look;
  const clear = (color: string) => contrastRatio(color, behind) >= 1.3;
  const shown = colors.filter(clear);
  const pool = shown.length > 0 ? shown : [clear(pale) ? pale : ink];
  const skin = distinct(behind, [pick(look.skins, own[0]), ...look.skins], 40);
  const top = distinct(skin, [pick(pool, own[1]), pick(pool, own[2]), ...pool, pale, ink], 92);
  const low = distinct(top, [pick(pool, own[3]), clear(ink) ? lerpColor(ink, pale, 0.12) : pale, pick(pool, own[4]), pale, ink], 85);
  const cut = pick(['trousers', 'trousers', 'skirt', 'dress', 'coat', 'trousers'] as const, own[8]);
  const child = own[11] < 0.2;
  const grey = !child && own[16] < 0.16;
  return {
    skin,
    hair: distinct(skin, [grey ? lerpColor(ink, pale, 0.78) : pick(look.hairs, own[5]), ...look.hairs, ink], 55),
    top,
    low,
    trim: distinct(top, [pick(pool, own[6]), pale, ink], 85),
    shoe: distinct(low, [clear(ink) ? ink : pale, pick(pool, own[7]), pale], 60),
    style: Math.floor(own[9] * 10),
    beard: (cut === 'trousers' || cut === 'coat') && !child && own[12] < 0.45 ? 1 + Math.floor(own[13] * 2) : 0,
    cut,
    cloth: Math.floor(own[10] * 6),
    wide: 0.95 + own[14] * 0.45,
    child,
    specs: own[15] < 0.16,
  };
}

/** The same person as a child: no beard, no bald head and no grey hair */
const asChild = (look: Look, wear: Wear, change: Partial<Wear> = {}): Wear => ({
  ...wear,
  child: true,
  beard: 0,
  style: wear.style === 6 ? 0 : wear.style,
  hair: wear.hair === lerpColor(look.ink, look.pale, 0.78) ? distinct(wear.skin, [...look.hairs, look.ink], 55) : wear.hair,
  ...change,
});

interface Pose {
  hip: Dot;
  neck: Dot;
  /** The hand on the left (or behind), then the one on the right (or in front) */
  hands: readonly [Dot, Dot];
  feet: readonly [Dot, Dot];
  /** -1 looks left, 0 at us, 1 right */
  face: number;
  /** Seen from behind */
  back?: boolean;
  nod?: number;
  /** Which way elbows and knees bend, 1 or -1 */
  arms?: readonly [number, number];
  legs?: readonly [number, number];
}

const STAND: Pose = { hip: [0, -0.47], neck: [0, -0.78], hands: [[-0.14, -0.46], [0.14, -0.46]], feet: [[-0.06, 0], [0.06, 0]], face: 0, arms: [1, -1], legs: [0, 0] };
const posed = (change: Partial<Pose>, base: Pose = STAND): Pose => ({ ...base, ...change });

type Mood = 'smile' | 'open' | 'closed' | 'sour' | 'laugh' | 'calm';

interface Extras {
  mood?: Mood;
  /** Drawn on the head (radius one), on the chest, or in the hands; the pen stands at that place */
  hat?: (pen: Pen) => void;
  torso?: (pen: Pen) => void;
  held?: readonly [((pen: Pen) => void) | null, ((pen: Pen) => void) | null];
  /** Between the body and the arm in front */
  lap?: (pen: Pen) => void;
  /** Behind the whole person; the pen stands at the neck */
  cape?: (pen: Pen) => void;
}

/** A head of radius one. `face` turns it from -1 to 1. */
function drawHead(pen: Pen, wear: Pick<Wear, 'skin' | 'hair' | 'style' | 'beard' | 'specs'>, face: number, back: boolean, mood: Mood, hat?: (pen: Pen) => void) {
  const { look } = pen;
  const { skin, hair, style, beard, specs } = wear;
  const way = face < 0 ? -1 : 1;
  const sheen = light(look, hair, 0.22);
  if (style === 1) pen.ball(hair, -face * 0.5, -1.16, 0.46, 0.42);
  if (style === 3) for (const side of face ? [-way] : [-1, 1]) {
    pen.blob(hair, [[side * 0.8, -0.35], [side * 1.5, -0.45], [side * 1.72, 0.3], [side * 1.42, 0.95], [side * 1.05, 0.3]]);
    pen.ball(look.pale, side * 0.98, -0.16, 0.16, 0.2, 0, 0.05);
  }
  if (!back) {
    if (style === 2) pen.blob(hair, [[0, -1.1], [1.06, -0.6], [1.18, 0.5], [1.06, 1.36], [0, 1.2], [-1.06, 1.36], [-1.18, 0.5], [-1.06, -0.6]]);
    if (style === 5) pen.blob(hair, [[0, -1.1], [1.06, -0.6], [1.22, 0.2], [1.02, 0.72], [-1.02, 0.72], [-1.22, 0.2], [-1.06, -0.6]]);
    if (style === 4) for (let i = 0; i < 11; i++) pen.ball(hair, Math.cos(i * 0.4 + 2.72) * 0.94, -0.16 + Math.sin(i * 0.4 + 2.72) * 0.94, 0.38, 0.38, 0, pen.rim * 0.8);
  }
  for (const side of [-1, 1]) if (!face || side !== way) pen.ball(skin, side * 0.96 - face * 0.16, 0.1, 0.17, 0.22);
  pen.blob(skin, [[0, -1], [0.78, -0.68], [0.96, 0.06], [0.68, 0.74], [0, 1.02], [-0.68, 0.74], [-0.96, 0.06], [-0.78, -0.68]]);
  if (back) {
    const drop = style === 2 ? 1.36 : style === 5 ? 0.8 : style === 6 ? 0.5 : 0.62;
    if (style === 4) for (const [x, y, r] of [[-0.6, -0.6, 0.5], [0, -0.82, 0.52], [0.6, -0.6, 0.5], [-0.84, 0, 0.42], [0.84, 0, 0.42], [-0.5, 0.42, 0.44], [0.5, 0.42, 0.44], [0, 0.1, 0.7]]) pen.ball(hair, x, y, r, r, 0, pen.rim * 0.8);
    else pen.blob(hair, [[0, -1.12], [0.86, -0.74], [1.05, 0], [0.9, drop * 0.8], [0, drop], [-0.9, drop * 0.8], [-1.05, 0], [-0.86, -0.74]]);
    if (style !== 4) for (const x of [-0.45, 0, 0.45]) pen.curve(sheen, 0.06, [[x * 0.5, -0.8], [x * 1.3, -0.1], [x * 1.2, drop * 0.72]]);
    if (style === 9) pen.limb(hair, [[0, 0.3], [0.06, 1], [0, 1.9]], [0.34, 0.28, 0.1]);
    hat?.(pen);
    return;
  }
  const s = face * 0.3;
  if (style === 6) for (const side of [-1, 1]) pen.blob(hair, [[side * 0.86, -0.4], [side * 1.12, 0], [side * 1.0, 0.36], [side * 0.8, 0.1]]);
  else if (style === 8) pen.blob(hair, [[-1.02, 0.1], [-1.12, -0.6], [-0.5, -1.14], [0.3, -1.6], [1.02, -1.34], [1.06, -0.72], [0.98, 0.04], [0.8, -0.42], [0, -0.52], [-0.78, -0.4]]);
  else pen.form(hair, (c) => {
    c.moveTo(-1.02, 0.08);
    c.bezierCurveTo(-1.2, -1.38, 1.2, -1.38, 1.02, 0.08);
    if (style === 7 || style === 9) {
      c.quadraticCurveTo(0.94, -0.36, 0.72, -0.44);
      c.quadraticCurveTo(0, -0.34, -0.4 + s, -0.74);
      c.quadraticCurveTo(-0.86, -0.4, -1.02, 0.08);
    } else {
      c.quadraticCurveTo(0.9, -0.36, 0.42 + s, -0.5);
      c.quadraticCurveTo(-0.5 + s, -0.56, -0.8 + s * 0.6, -0.24);
      c.quadraticCurveTo(-0.94, -0.12, -1.02, 0.08);
    }
  });
  if (style === 9) {
    pen.limb(hair, [[-way * 0.84, 0.2], [-way * 1.05, 0.9], [-way * 0.86, 1.72]], [0.24, 0.27, 0.12]);
    for (const y of [0.62, 0.96, 1.3]) pen.line(deep(look, hair, 0.4), 0.05, [-way * 1.2, y - 0.08], [-way * 0.78, y + 0.1]);
  }
  const line = distinct(skin, [look.ink, look.pale], 55);
  const blush = lerpColor(skin, look.single ? look.ink : near(look, 6, 0.5), 0.24);
  const [a, b] = [s - 0.35 * (1 + (face > 0 ? 0 : -Math.abs(face) * 0.3)), s + 0.35 * (1 + (face < 0 ? 0 : -Math.abs(face) * 0.3))];
  const eyeY = 0.02;
  for (const x of [a, b]) {
    pen.disc(blush, x + (x < s ? -0.2 : 0.2) * (1 - Math.abs(face) * 0.5), 0.36, 0.17, 0.12);
    if (mood === 'closed' || mood === 'laugh') pen.arc(line, 0.09, x, eyeY + (mood === 'laugh' ? 0.08 : -0.06), 0.14, (mood === 'laugh' ? 1.1 : 0.1) * Math.PI, (mood === 'laugh' ? 1.9 : 0.9) * Math.PI);
    else pen.disc(line, x, eyeY, 0.1, 0.13);
    if (specs) pen.form(withAlpha(near(look, 200, 0.75), 0.45), (c) => c.ellipse(x, eyeY + 0.02, 0.26, 0.26, 0, 0, TAU), 0.09, line);
  }
  if (specs) pen.line(line, 0.08, [a + 0.24, eyeY], [b - 0.24, eyeY]);
  pen.disc(lerpColor(skin, look.ink, 0.2), s * 1.35, 0.22, 0.1, 0.075);
  const y = beard ? 0.7 : 0.56;
  if (beard === 2) {
    pen.blob(hair, [[-0.96, 0.16], [-0.66, 0.5], [s, 0.36], [0.66, 0.5], [0.96, 0.16], [0.84, 0.94], [s, 1.4], [-0.84, 0.94]]);
    pen.disc(skin, s, 0.68, 0.3, 0.17);
  }
  if (beard === 1) for (const side of [-1, 1]) pen.limb(hair, [[s + side * 0.05, 0.4], [s + side * 0.34, 0.46], [s + side * 0.6, 0.26]], [0.12, 0.12, 0.04], 0.05);
  if (mood === 'open') pen.disc(line, s, y + 0.02, 0.15, 0.17);
  else if (mood === 'laugh') pen.form(line, (c) => {
    c.moveTo(s - 0.3, y - 0.1);
    c.quadraticCurveTo(s, y - 0.02, s + 0.3, y - 0.1);
    c.quadraticCurveTo(s, y + 0.44, s - 0.3, y - 0.1);
  }, 0);
  else if (mood === 'sour') pen.arc(line, 0.09, s, y + 0.2, 0.22, 1.2 * Math.PI, 1.8 * Math.PI);
  else if (mood === 'calm') pen.line(line, 0.09, [s - 0.16, y], [s + 0.16, y]);
  else pen.arc(line, 0.09, s, y - 0.2, 0.26, 0.16 * Math.PI, 0.84 * Math.PI);
  hat?.(pen);
}

function drawPerson(pen: Pen, wear: Wear, pose: Pose, extra: Extras = {}) {
  const { look } = pen;
  const { skin, top, low, trim, shoe, cut, cloth, wide, child } = wear;
  const { hip, neck, hands, feet, face, back = false, nod = 0, arms = [1, -1], legs = [-1, -1] } = pose;
  const [ux, uy] = [hip[0] - neck[0], hip[1] - neck[1]];
  const spine = Math.hypot(ux, uy) || 1;
  /** A place on the torso: along the spine from neck (0) to hip (1), and across it */
  const on = (along: number, across: number): Dot => [neck[0] + ux * along + (uy / spine) * across * wide, neck[1] + uy * along - (ux / spine) * across * wide];
  const slim = 1 - Math.abs(face) * 0.3;
  const lean = Math.atan2(-ux, uy);
  const bare = cut === 'skirt' || cut === 'dress';
  const leg = (i: 0 | 1) => {
    const start = on(1, (i ? 1 : -1) * 0.036);
    const foot: Dot = [feet[i][0], feet[i][1] - 0.035];
    const knee = legs[i] ? elbow(start, foot, 0.225, 0.225, legs[i]) : between(start, foot, 0.5);
    pen.limb(bare ? skin : low, [start, knee, foot], bare ? [0.036, 0.031, 0.024] : [0.054, 0.046, 0.036]);
    const [x, y] = foot;
    if (Math.abs(face) < 0.3) pen.ball(shoe, x + (i ? 0.012 : -0.012), y + 0.014, 0.048, 0.03);
    else pen.form(shoe, (c) => {
      const w = face < 0 ? -1 : 1;
      c.moveTo(x - w * 0.042, y - 0.01);
      c.lineTo(x + w * 0.02, y - 0.014);
      c.quadraticCurveTo(x + w * 0.095, y, x + w * 0.09, y + 0.035);
      c.lineTo(x - w * 0.042, y + 0.035);
      c.closePath();
    });
  };
  const arm = (i: 0 | 1) => {
    const start = on(0.14, (i ? 1 : -1) * 0.076 * slim);
    const joint = elbow(start, hands[i], 0.16, 0.16, arms[i]);
    const reach = Math.min(1, 0.318 / Math.max(0.01, Math.hypot(hands[i][0] - start[0], hands[i][1] - start[1])));
    const hand = between(start, hands[i], reach);
    pen.limb(face && i === (face > 0 ? 0 : 1) ? deep(look, top, 0.16) : top, [start, joint, between(joint, hand, 0.74)], [0.042, 0.035, 0.031]);
    pen.ball(skin, hand[0], hand[1], 0.031);
    const held = extra.held?.[i];
    if (held) pen.at(hand[0], hand[1], 1, held);
  };
  if (extra.cape) pen.at(neck[0], neck[1], 1, extra.cape, lean);
  const [rear, front] = (face < 0 ? [1, 0] : [0, 1]) as [0 | 1, 0 | 1];
  if (back) {
    arm(0);
    arm(1);
  } else if (face) arm(rear);
  leg(rear);
  leg(front);
  const [w0, w1] = [0.078 * slim, 0.072 * slim];
  const hem = cut === 'dress' ? 0.3 : cut === 'coat' ? 0.24 : cut === 'skirt' ? 0.22 : 0;
  const flare = cut === 'coat' ? 0.105 : 0.16;
  const sway = (feet[0][0] + feet[1][0]) / 2 - hip[0];
  const skirt = (c: Ctx, from: number) => {
    const y = hip[1] + hem;
    c.moveTo(...on(from, -w1 * 0.95));
    c.quadraticCurveTo(hip[0] - 0.085 * wide, hip[1] + 0.02, hip[0] - flare * wide + sway * 0.6, y);
    c.quadraticCurveTo(hip[0] + sway * 0.6, y + 0.04, hip[0] + flare * wide + sway * 0.6, y);
    c.quadraticCurveTo(hip[0] + 0.085 * wide, hip[1] + 0.02, ...on(from, w1 * 0.95));
    c.closePath();
  };
  const trunk = (c: Ctx) => {
    c.moveTo(...on(0.06, -w0));
    c.quadraticCurveTo(...on(-0.02, -w0 * 0.9), ...on(-0.03, -0.026));
    c.lineTo(...on(-0.03, 0.026));
    c.quadraticCurveTo(...on(-0.02, w0 * 0.9), ...on(0.06, w0));
    if (hem && cut !== 'skirt') {
      const [y, mid] = [hip[1] + hem, hip[0] + sway * 0.6];
      c.quadraticCurveTo(...on(0.5, w0 * 1.02), ...on(0.74, w1 * 0.94));
      c.quadraticCurveTo(hip[0] + 0.088 * wide, hip[1] + 0.03, mid + flare * wide, y);
      c.quadraticCurveTo(mid, y + 0.04, mid - flare * wide, y);
      c.quadraticCurveTo(hip[0] - 0.088 * wide, hip[1] + 0.03, ...on(0.74, -w1 * 0.94));
    } else {
      c.quadraticCurveTo(...on(0.5, w0 * 1.04), ...on(1.04, w1 * 1.04));
      c.quadraticCurveTo(...on(1.1, 0), ...on(1.04, -w1 * 1.04));
    }
    c.quadraticCurveTo(...on(0.5, -w0 * 1.02), ...on(0.06, -w0));
    c.closePath();
  };
  pen.form(top, trunk);
  if (pen.pixel > 45) pen.clip(trunk, () => {
    if (cloth === 1) for (const t of [0.2, 0.44, 0.68, 0.92]) pen.line(trim, 0.026, on(t, -0.13), on(t, 0.13));
    if (cloth === 2) for (let i = 0; i < 15; i++) pen.disc(trim, ...on(0.12 + Math.floor(i / 3) * 0.21, ((i % 3) - 1) * 0.055 + (Math.floor(i / 3) % 2) * 0.026), 0.012);
    if (cloth === 3 && !back) pen.facet(trim, on(0, -0.045 + face * 0.02), on(0, 0.045 + face * 0.02), on(0.6, face * 0.03));
    if (cloth === 4) pen.facet(trim, on(0.32, -0.13), on(0.32, 0.13), on(0.56, 0.13), on(0.56, -0.13));
    if (cloth === 5) for (let i = 0; i < 9; i++) {
      const [t, w] = [0.2 + Math.floor(i / 3) * 0.28, ((i % 3) - 1) * 0.07 + (Math.floor(i / 3) % 2) * 0.035];
      pen.facet(trim, on(t - 0.11, w), on(t, w + 0.026), on(t + 0.11, w), on(t, w - 0.026));
    }
  });
  if (cut === 'skirt') pen.form(low, (c) => skirt(c, 0.78));
  if (cut === 'dress') pen.clip(trunk, () => pen.curve(trim, 0.024, [[hip[0] - flare * wide * 1.1 + sway * 0.6, hip[1] + hem - 0.035], [hip[0] + sway * 0.6, hip[1] + hem - 0.012], [hip[0] + flare * wide * 1.1 + sway * 0.6, hip[1] + hem - 0.035]]));
  if (cut === 'coat') {
    pen.line(deep(look, top, 0.45), 0.012, on(0.7, 0), [hip[0] + sway * 0.6, hip[1] + hem + 0.015]);
    pen.line(trim, 0.024, on(0.86, -w1), on(0.86, w1));
  }
  if (extra.torso) pen.at(neck[0], neck[1], 1, extra.torso, lean);
  extra.lap?.(pen);
  pen.limb(skin, [on(0.04, 0), [neck[0] + Math.sin(lean) * 0.03, neck[1] - 0.04]], [0.028, 0.027], 0);
  const size = child ? 0.132 : 0.108;
  const tilt = lean * 0.6 + nod;
  pen.at(neck[0] + Math.sin(tilt) * size * 1.12 + face * 0.014, neck[1] + 0.012 - Math.cos(tilt) * size * 1.12, size, (head) => drawHead(head, wear, face, back, extra.mood ?? 'smile', extra.hat), tilt, false, Math.max(0.1, pen.rim / size));
  if (!back) {
    if (!face) arm(0);
    arm(face ? front : 1);
  }
}

/** Hats for a head of radius one */
const HATS = {
  cap: (color: string, face = 0) => (pen: Pen) => {
    pen.form(color, (c) => {
      c.moveTo(-1.08, -0.34);
      c.bezierCurveTo(-1.12, -1.5, 1.12, -1.5, 1.08, -0.34);
      c.quadraticCurveTo(0, -0.6, -1.08, -0.34);
    });
    pen.form(deep(pen.look, color, 0.2), (c) => {
      const x = face * 0.75;
      c.moveTo(x - 0.72, -0.46);
      c.quadraticCurveTo(x, -0.86, x + 0.72, -0.46);
      c.quadraticCurveTo(x + face * 0.5, -0.16, x - 0.72, -0.46);
    });
  },
  straw: (color: string, band: string) => (pen: Pen) => {
    pen.ball(color, 0, -0.5, 1.72, 0.36);
    pen.form(color, (c) => {
      c.moveTo(-0.86, -0.54);
      c.bezierCurveTo(-0.86, -1.6, 0.86, -1.6, 0.86, -0.54);
      c.quadraticCurveTo(0, -0.36, -0.86, -0.54);
    });
    pen.stroke(band, 0.17, (c) => {
      c.moveTo(-0.84, -0.68);
      c.quadraticCurveTo(0, -0.48, 0.84, -0.68);
    });
  },
  bobble: (color: string, trim: string) => (pen: Pen) => {
    pen.form(color, (c) => {
      c.moveTo(-1.06, -0.34);
      c.bezierCurveTo(-1.06, -1.72, 1.06, -1.72, 1.06, -0.34);
      c.quadraticCurveTo(0, -0.54, -1.06, -0.34);
    });
    pen.limb(trim, [[-1.02, -0.4], [0, -0.56], [1.02, -0.4]], [0.16, 0.16, 0.16]);
    pen.ball(trim, 0, -1.5, 0.3);
  },
  scarf: (color: string, trim: string) => (pen: Pen) => {
    const ring = (c: Ctx) => {
      c.moveTo(0, -1.22);
      c.bezierCurveTo(1.5, -1.2, 1.4, 0.6, 0.72, 1.06);
      c.quadraticCurveTo(0, 1.4, -0.72, 1.06);
      c.bezierCurveTo(-1.4, 0.6, -1.5, -1.2, 0, -1.22);
      c.closePath();
      c.moveTo(0, -0.62);
      c.bezierCurveTo(-0.95, -0.6, -0.95, 0.5, -0.56, 0.8);
      c.quadraticCurveTo(0, 1.06, 0.56, 0.8);
      c.bezierCurveTo(0.95, 0.5, 0.95, -0.6, 0, -0.62);
      c.closePath();
    };
    pen.form(color, ring);
    pen.stroke(trim, 0.09, (c) => {
      c.moveTo(-0.9, -0.44);
      c.bezierCurveTo(-0.5, -0.98, 0.5, -0.98, 0.9, -0.44);
    });
  },
  turban: (color: string, jewel: string) => (pen: Pen) => {
    pen.blob(color, [[-1.14, -0.3], [-1.24, -0.96], [-0.5, -1.5], [0.46, -1.52], [1.22, -0.98], [1.12, -0.3], [0, -0.54]]);
    for (const k of [0, 1, 2]) pen.curve(deep(pen.look, color, 0.32), 0.07, [[-1.06 + k * 0.26, -0.46 - k * 0.32], [-0.06 + k * 0.1, -0.72 - k * 0.27], [1.04 - k * 0.1, -0.6 - k * 0.3]]);
    pen.ball(jewel, 0, -0.68, 0.15, 0.18, 0, 0.05);
  },
  beret: (color: string) => (pen: Pen) => {
    pen.blob(color, [[-1.02, -0.42], [-1.3, -0.86], [-0.5, -1.32], [0.6, -1.22], [1.34, -0.72], [0.98, -0.42], [0, -0.62]]);
    pen.line(color, 0.14, [0.02, -1.24], [0.1, -1.5]);
  },
  top: (color: string, band: string) => (pen: Pen) => {
    pen.box(color, -0.74, -1.9, 1.48, 1.32, [0.14, 0.14, 0, 0]);
    pen.box(color, -1.28, -0.7, 2.56, 0.2, 0.1);
    pen.flat(band, -0.72, -0.98, 1.44, 0.24);
  },
};

/**
 * Prints like a stone press: every colour is laid down first, a little beside its place,
 * and the dark key line comes on top. Nothing gets thinner than a pixel.
 */
class Pen {
  constructor(
    readonly ctx: Ctx,
    readonly look: Look,
    /** Pixels per unit of the thing */
    readonly pixel: number,
    readonly rim: number,
    /** How far the first colour misses its place */
    readonly slip: Dot = [0, 0],
  ) {}

  /** The same drawing plane moved, turned and scaled */
  at(x: number, y: number, size: number, draw: (pen: Pen) => void, turn = 0, mirror = false, rim = this.rim / size) {
    const { ctx, look, pixel, slip } = this;
    ctx.save();
    ctx.translate(x, y);
    if (turn) ctx.rotate(turn);
    ctx.scale(mirror ? -size : size, size);
    const [a, b] = [slip[0] * Math.cos(turn) + slip[1] * Math.sin(turn), slip[1] * Math.cos(turn) - slip[0] * Math.sin(turn)];
    draw(new Pen(ctx, look, pixel * size, rim, [(mirror ? -a : a) / size, b / size]));
    ctx.restore();
  }

  form(color: string, trace: (ctx: Ctx) => void, rim = this.rim, edge?: string) {
    const { ctx, look, pixel, slip } = this;
    // Three stones, three misfits
    const stone = (color.charCodeAt(2) + color.charCodeAt(4) + color.charCodeAt(6)) % 3;
    const [cos, sin] = [Math.cos(stone * 2.1), Math.sin(stone * 2.1)];
    ctx.save();
    ctx.translate(slip[0] * cos - slip[1] * sin, slip[0] * sin + slip[1] * cos);
    ctx.fillStyle = color;
    ctx.beginPath();
    trace(ctx);
    ctx.fill();
    ctx.restore();
    if (rim <= 0) return;
    ctx.beginPath();
    trace(ctx);
    ctx.lineJoin = 'round';
    ctx.lineWidth = Math.max(rim, 1.2 / pixel);
    ctx.strokeStyle = edge ?? look.ink;
    ctx.stroke();
  }

  box(color: string, x: number, y: number, w: number, h: number, r: number | number[] = 0, rim?: number) {
    this.form(color, (ctx) => ctx.roundRect(x, y, w, h, r), rim);
  }

  poly(color: string, points: readonly Dot[], rim?: number) {
    this.form(
      color,
      (ctx) => {
        for (const [i, point] of points.entries()) ctx[i ? 'lineTo' : 'moveTo'](...point);
        ctx.closePath();
      },
      rim,
    );
  }

  blob(color: string, points: readonly Dot[], rim?: number) {
    this.form(color, (ctx) => traceSmooth(ctx, points), rim);
  }

  ball(color: string, x: number, y: number, rx: number, ry = rx, turn = 0, rim?: number) {
    this.form(color, (ctx) => ctx.ellipse(x, y, rx, ry, turn, 0, TAU), rim);
  }

  flat(color: string, x: number, y: number, w: number, h: number, r: number | number[] = 0) {
    this.box(color, x, y, w, h, r, 0);
  }

  disc(color: string, x: number, y: number, rx: number, ry = rx, turn = 0) {
    this.ball(color, x, y, rx, ry, turn, 0);
  }

  facet(color: string, ...points: Dot[]) {
    this.poly(color, points, 0);
  }

  /** Arms, legs, tails: half widths at each point, round ends */
  limb(color: string, points: readonly Dot[], widths: readonly number[], rim?: number) {
    const spots = sampleLimb(points, widths, points.length < 3 ? 1 : this.pixel > 110 ? 7 : 4);
    const last = spots.length - 1;
    const heading = spots.map((_, i) => {
      const [a, b] = [spots[Math.max(0, i - 1)], spots[Math.min(last, i + 1)]];
      return Math.atan2(b[1] - a[1], b[0] - a[0]);
    });
    this.form(
      color,
      (ctx) => {
        spots.forEach(([x, y, w], i) => ctx[i ? 'lineTo' : 'moveTo'](x + Math.sin(heading[i]) * w, y - Math.cos(heading[i]) * w));
        const [x1, y1, w1] = spots[last];
        ctx.arc(x1, y1, w1, heading[last] - Math.PI / 2, heading[last] + Math.PI / 2);
        for (let i = last; i >= 0; i--) ctx.lineTo(spots[i][0] - Math.sin(heading[i]) * spots[i][2], spots[i][1] + Math.cos(heading[i]) * spots[i][2]);
        const [x0, y0, w0] = spots[0];
        ctx.arc(x0, y0, w0, heading[0] + Math.PI / 2, heading[0] + Math.PI * 1.5);
        ctx.closePath();
      },
      rim,
    );
  }

  line(color: string, width: number, ...points: Dot[]) {
    this.stroke(color, width, (ctx) => {
      for (const [i, point] of points.entries()) ctx[i ? 'lineTo' : 'moveTo'](...point);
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

  /** Ornament inside an outline */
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

interface Kit {
  look: Look;
  /** The unprinted paper */
  paper: string;
  /** Behind the figures */
  back: string;
  ray: string;
  floor: string;
  /** The bright inks of this sheet */
  dye: (k: number) => string;
  wears: Wear[];
  grain: number;
  /** Places and sizes of the crayon's crumbs in a square of 0.8 units */
  crumbs: readonly number[];
  /** Pixels of one crumb */
  crumb: number;
}

const TILE = 0.8;

/** Crumbs of crayon inside a shape. `dense` says how many, from 0 to 1, at a place of the box from 0 to 1. */
function crayon(pen: Pen, kit: Kit, color: string, trace: ((ctx: Ctx) => void) | null, [x, y, w, h]: readonly [number, number, number, number], dense: (u: number, v: number) => number) {
  if (kit.grain <= 0) return;
  const { ctx } = pen;
  const { crumbs } = kit;
  const size = kit.crumb / pen.pixel;
  ctx.save();
  if (trace) {
    ctx.beginPath();
    trace(ctx);
    ctx.clip();
  }
  ctx.fillStyle = color;
  ctx.beginPath();
  for (let i = Math.floor(x / TILE); i * TILE < x + w; i++) for (let j = Math.floor(y / TILE); j * TILE < y + h; j++) for (let k = 0; k < crumbs.length; k += 3) {
    const [a, b] = [(i + crumbs[k]) * TILE, (j + crumbs[k + 1]) * TILE];
    if (a < x || a > x + w || b < y || b > y + h) continue;
    const lot = crumbs[k + 2];
    if (lot < dense((a - x) / w, (b - y) / h) * kit.grain) ctx.rect(a, b, size * (0.7 + ((k * 7) % 10) * 0.09), size * (0.7 + ((k * 3) % 10) * 0.07));
  }
  ctx.fill();
  ctx.restore();
}

const star = (pen: Pen, color: string, x: number, y: number, r: number, turn = 0, rim?: number) => pen.poly(color, Array.from({ length: 10 }, (_, i): Dot => { const [a, b] = polar(i % 2 ? r * 0.44 : r, (i / 10) * TAU - Math.PI / 2 + turn); return [x + a, y + b]; }), rim);

// ── Heavy people ─────────────────────────────────

interface Body {
  hip: Dot;
  neck: Dot;
  hands: readonly [Dot, Dot];
  feet: readonly [Dot, Dot];
  arms: readonly [number, number];
  legs: readonly [number, number];
  face?: number;
  nod?: number;
  mood?: Mood;
  woman?: boolean;
  bulk?: number;
  suit: string;
  trim: string;
  /** 0 stripes, 1 spots of a big cat, 2 stars, 3 diamonds */
  motif: number;
  wear: Wear;
  /** The arms cross in front of the head and the chest */
  before?: boolean;
  hat?: (pen: Pen) => void;
}

/** Ends that roll up. Radius of the head is one. */
const curls = (color: string, wide = 1) => (pen: Pen) => {
  for (const side of [-1, 1]) {
    pen.limb(color, [[side * 0.04, 0.4], [side * 0.36 * wide, 0.5], [side * 0.8 * wide, 0.36], [side * 1.02 * wide, 0.06], [side * 0.84 * wide, -0.14], [side * 0.72 * wide, 0.04]], [0.13, 0.17, 0.13, 0.09, 0.07, 0.045], 0.07);
  }
};

function hero(pen: Pen, kit: Kit, body: Body) {
  const { look } = pen;
  const { hip, neck, hands, feet, arms, legs, face = 0, nod = 0, mood = 'calm', woman = false, bulk = 1, suit, trim, motif, wear, before = false, hat } = body;
  const { skin } = wear;
  const [ux, uy] = [hip[0] - neck[0], hip[1] - neck[1]];
  const spine = Math.hypot(ux, uy);
  const on = (along: number, across: number): Dot => [neck[0] + ux * along + (uy / spine) * across * bulk, neck[1] + uy * along - (ux / spine) * across * bulk];
  const shade = deep(look, skin, 0.4);
  const boot = kit.dye(2);
  for (const i of [0, 1] as const) {
    const start = on(1.02, (i ? 1 : -1) * 0.075);
    const foot: Dot = [feet[i][0], feet[i][1] - 0.05];
    const knee = legs[i] ? elbow(start, foot, 0.27, 0.27, legs[i]) : between(start, foot, 0.5);
    const calf = between(knee, foot, 0.36);
    pen.limb(skin, [start, between(start, knee, 0.4), knee, calf, foot], [0.088, 0.093, 0.062, 0.07, 0.044].map((w) => w * bulk));
    pen.limb(suit, [start, between(start, knee, 0.6)], [0.094 * bulk, 0.092 * bulk]);
    const top = between(knee, foot, 0.42);
    pen.limb(boot, [top, between(top, foot, 0.5), foot], [0.066 * bulk, 0.06 * bulk, 0.046 * bulk]);
    pen.blob(boot, [[foot[0] - 0.05, foot[1] - 0.02], [foot[0] + (i ? 0.03 : -0.03), foot[1] - 0.035], [foot[0] + (i ? 0.13 : 0.05), foot[1] + 0.03], [foot[0] + (i ? 0.12 : 0.05), foot[1] + 0.055], [foot[0] - (i ? 0.05 : 0.12), foot[1] + 0.055], [foot[0] - (i ? 0.05 : 0.13), foot[1] + 0.03]]);
    for (const t of [0.2, 0.45, 0.7]) {
      const [x, y] = between(top, foot, t);
      pen.line(trim, 0.012, [x - 0.026, y - 0.008], [x + 0.026, y + 0.008]);
    }
  }
  const half = woman ? [0.05, 0.13, 0.145, 0.1, 0.12, 0.15] : [0.06, 0.17, 0.195, 0.165, 0.135, 0.135];
  const ts = [-0.06, 0.06, 0.24, 0.6, 0.84, 1.08];
  const outline: Dot[] = [...ts.map((t, i) => on(t, half[i])), ...ts.map((t, i) => on(t, -half[i])).reverse()];
  const trunk = (c: Ctx) => traceSmooth(c, outline);
  const arm = (i: 0 | 1) => {
    const start = on(0.12, (i ? 1 : -1) * (woman ? 0.115 : 0.15));
    const [upper, lower] = [0.19, 0.185];
    const joint = elbow(start, hands[i], upper, lower, arms[i]);
    const reach = Math.min(1, (upper + lower) / Math.max(0.01, Math.hypot(hands[i][0] - start[0], hands[i][1] - start[1])));
    const hand = between(start, hands[i], reach);
    const muscle = woman ? 0.86 : 1;
    pen.limb(skin, [start, between(start, joint, 0.5), joint, between(joint, hand, 0.35), hand], [0.07, 0.083, 0.052, 0.066, 0.036].map((w) => w * bulk * muscle));
    const bump = between(start, joint, 0.5);
    pen.arc(shade, 0.011, bump[0], bump[1], 0.05, Math.atan2(joint[1] - start[1], joint[0] - start[0]) + 0.4, Math.atan2(joint[1] - start[1], joint[0] - start[0]) + 1.7);
    pen.limb(trim, [between(joint, hand, 0.7), between(joint, hand, 0.9)], [0.048 * bulk, 0.045 * bulk]);
    pen.ball(skin, hand[0], hand[1], 0.05, 0.047);
  };
  if (!before) { arm(0); arm(1); }
  pen.form(skin, trunk);
  pen.clip(trunk, () => {
    const cut = woman ? 0.2 : 0.34;
    pen.facet(suit, on(cut, -0.3), on(cut + 0.1, 0), on(cut, 0.3), on(1.3, 0.3), on(1.3, -0.3));
    pen.facet(suit, on(-0.1, woman ? 0.1 : 0.15), on(-0.1, woman ? 0.05 : 0.08), on(cut + 0.12, 0.02), on(cut + 0.1, 0.12));
    if (woman) pen.facet(suit, on(-0.1, -0.1), on(-0.1, -0.05), on(cut + 0.12, -0.02), on(cut + 0.1, -0.12));
    if (motif === 0) for (let k = -4; k < 5; k++) pen.facet(trim, on(cut + 0.02, k * 0.066), on(cut + 0.02, k * 0.066 + 0.028), on(1.2, k * 0.06 + 0.026), on(1.2, k * 0.06));
    if (motif === 1) for (let k = 0; k < 18; k++) {
      const [t, s] = [cut + 0.13 + Math.floor(k / 4) * 0.17, ((k % 4) - 1.5) * 0.072 + (Math.floor(k / 4) % 2) * 0.034];
      pen.ball(trim, ...on(t, s), 0.02, 0.016, k, 0);
      pen.disc(suit, ...on(t + 0.012, s + 0.006), 0.008);
    }
    if (motif === 2) for (const [t, s, r] of [[0.52, 0, 0.06], [0.72, -0.075, 0.034], [0.72, 0.075, 0.034], [0.95, 0, 0.04]]) star(pen, trim, ...on(t, s), r, 0, 0);
    if (motif === 3) for (let k = 0; k < 20; k++) {
      const [t, s] = [cut + 0.08 + Math.floor(k / 5) * 0.2, ((k % 5) - 2) * 0.066 + (Math.floor(k / 5) % 2) * 0.033];
      pen.facet(trim, on(t - 0.1, s), on(t, s + 0.03), on(t + 0.1, s), on(t, s - 0.03));
    }
  });
  const box = [Math.min(...outline.map(([x]) => x)), Math.min(...outline.map(([, y]) => y)), 0.46 * bulk, spine * 1.2] as const;
  crayon(pen, kit, look.ink, trunk, box, (u) => Math.max(0, u - 0.52) * 1.5);
  if (!woman) pen.curve(shade, 0.012, [on(0.2, -0.11), on(0.27, -0.02), on(0.2, 0.05)]);
  pen.limb(kit.dye(2), [on(0.86, -0.125), on(0.88, 0), on(0.86, 0.125)], [0.026, 0.028, 0.026]);
  pen.ball(trim, ...on(0.88, 0), 0.04, 0.034);
  if (woman) pen.form(trim, (c) => {
    for (let k = 0; k <= 8; k++) {
      const [x, y] = [hip[0] + (k - 4) * 0.058 * bulk, hip[1] + (k % 2 ? 0.1 : 0.15) - Math.abs(k - 4) * 0.008];
      if (k) c.lineTo(x, y);
      else c.moveTo(x, y);
    }
    c.lineTo(...on(0.98, 0.14));
    c.lineTo(...on(0.98, -0.14));
    c.closePath();
  });
  pen.limb(skin, [on(0.08, 0), [neck[0], neck[1] - 0.05]], [0.06 * bulk, 0.054 * bulk], 0);
  pen.at(neck[0] + face * 0.02, neck[1] - 0.115, 0.122, (p) => drawHead(p, wear, face, false, mood, hat), nod);
  if (before) { arm(0); arm(1); }
}

/** Skin and hair of a person, without the everyday clothes */
const who = (kit: Kit, k: number, change: Partial<Wear> = {}): Wear => ({ ...kit.wears[k], specs: false, beard: 0, child: false, ...change });

/** Smaller people around the big ones */
function guest(pen: Pen, kit: Kit, k: number, x: number, y: number, size: number, pose: Partial<Pose>, extra: Extras = {}, change: Partial<Wear> = {}) {
  const wear = change.child ? asChild(kit.look, kit.wears[k], change) : { ...kit.wears[k], child: false, ...change };
  pen.at(x, y, size, (p) => drawPerson(p, wear, posed(pose), extra), 0, false, (pen.rim * 0.72) / size);
}

function dumbbell(pen: Pen, kit: Kit, x: number, y: number, w: number, r: number, turn = 0) {
  pen.at(x, y, 1, (p) => {
    p.line(kit.look.ink, 0.034, [-w / 2, 0], [w / 2, 0]);
    for (const side of [-1, 1]) {
      const iron = deep(kit.look, kit.dye(1), 0.4);
      p.ball(iron, (side * w) / 2, 0, r);
      crayon(p, kit, kit.paper, (c) => c.arc((side * w) / 2, 0, r, 0, TAU), [(side * w) / 2 - r, -r, r * 2, r * 2], (u, v) => Math.max(0, 0.9 - Math.hypot(u - 0.3, v - 0.28) * 2.2));
    }
  }, turn);
}

/** Lines that show a great effort */
const effort = (pen: Pen, kit: Kit, x: number, y: number, r: number) => {
  for (let i = 0; i < 7; i++) {
    const t = Math.PI * (1.12 + i * 0.127);
    const [a, b] = [polar(r, t), polar(r * 1.22, t)];
    pen.line(kit.look.ink, 0.016, [x + a[0], y + a[1]], [x + b[0], y + b[1]]);
  }
};

type Feat = (pen: Pen, kit: Kit) => void;

/** What the sheets show. The floor is at y = 0, the curtain at -1.62. */
const FEATS: readonly Feat[] = [
  (pen, kit) => { // A piano with its pianist
    const { look } = kit;
    hero(pen, kit, { hip: [0, -0.52], neck: [0, -0.84], hands: [[-0.27, -1.13], [0.27, -1.13]], feet: [[-0.17, 0], [0.17, 0]], arms: [-1, 1], legs: [1, -1], woman: true, bulk: 1.12, suit: kit.dye(0), trim: kit.paper, motif: 0, wear: who(kit, 0, { style: 1 }), mood: 'smile' });
    pen.box(kit.dye(2), -0.56, -1.21, 1.12, 0.055, 0.01);
    const wood = deep(look, kit.dye(1), 0.3);
    pen.box(wood, 0.1, -1.55, 0.4, 0.34, 0.012);
    pen.box(wood, 0.0, -1.4, 0.16, 0.06, 0.012);
    pen.box(kit.paper, 0.0, -1.42, 0.13, 0.024, 0.004, 0.008);
    pen.line(look.ink, 0.02, [0.02, -1.34], [0.02, -1.22]);
    pen.box(kit.paper, 0.13, -1.53, 0.11, 0.09, 0.006, 0.008);
    crayon(pen, kit, look.ink, null, [0.12, -1.54, 0.38, 0.33], (u) => u * 0.7);
    pen.box(kit.dye(2), -0.2, -1.34, 0.12, 0.03, 0.01);
    pen.line(look.ink, 0.018, [-0.14, -1.31], [-0.14, -1.22]);
    guest(pen, kit, 1, -0.14, -1.21, 0.38, { hip: [0, -0.35], neck: [0.03, -0.66], face: 0.8, hands: [[0.28, -0.56], [0.32, -0.54]], feet: [[0.14, 0], [0.18, 0]], arms: [-1, -1], legs: [-1, -1] }, { mood: 'closed' }, { cut: 'trousers', beard: 1 });
  },
  (pen, kit) => { // With both arms: one kitten
    const { look } = kit;
    for (const [x, t] of [[-0.44, 0.1], [0.45, -0.12]]) dumbbell(pen, kit, x, -0.09, 0.2, 0.085, t);
    hero(pen, kit, { hip: [0, -0.46], neck: [0, -0.8], hands: [[-0.09, -1.12], [0.09, -1.12]], feet: [[-0.24, 0], [0.24, 0]], arms: [-1, 1], legs: [1, -1], bulk: 1.16, suit: kit.dye(1), trim: kit.dye(2), motif: 1, wear: who(kit, 0, { style: 7 }), mood: 'closed', hat: curls(who(kit, 0).hair) });
    effort(pen, kit, 0, -1.16, 0.3);
    const fur = kit.dye(0);
    pen.at(0, -1.16, 1.2, (p) => {
      p.limb(fur, [[0.05, -0.02], [0.13, -0.03], [0.14, -0.12]], [0.018, 0.017, 0.012]);
      p.blob(fur, [[-0.055, 0.01], [-0.05, -0.08], [0, -0.12], [0.05, -0.08], [0.06, 0.01]]);
      for (const side of [-1, 1]) p.poly(fur, [[side * 0.012, -0.19], [side * 0.058, -0.24], [side * 0.062, -0.15]]);
      p.ball(fur, 0, -0.145, 0.068, 0.058);
      for (const side of [-1, 1]) {
        p.disc(look.ink, side * 0.026, -0.148, 0.01, 0.013);
        for (const d of [0, 0.018]) p.line(look.ink, 0.006, [side * 0.03, -0.122 + d], [side * 0.085, -0.13 + d * 1.6]);
      }
      p.disc(look.ink, 0, -0.127, 0.009, 0.007);
      p.box(fur, -0.04, -0.03, 0.03, 0.05, 0.012);
      p.box(fur, 0.01, -0.03, 0.03, 0.05, 0.012);
    });
    for (const [x, y] of [[-0.22, -0.98], [0.23, -1.0], [0.29, -0.86]]) pen.blob(kit.paper, [[x, y - 0.045], [x + 0.022, y], [x, y + 0.022], [x - 0.022, y]], 0.01);
  },
  (pen, kit) => { // Iron is soft for a seal
    const { look } = kit;
    const drum = kit.dye(0);
    pen.ball(drum, 0, -0.06, 0.4, 0.09);
    pen.form(drum, (c) => { c.moveTo(-0.4, -0.06); c.lineTo(-0.32, -0.36); c.lineTo(0.32, -0.36); c.lineTo(0.4, -0.06); c.closePath(); });
    for (let i = 0; i < 5; i++) star(pen, kit.dye(2), -0.26 + i * 0.13, -0.18, 0.05, 0.1);
    pen.ball(kit.paper, 0, -0.37, 0.33, 0.075);
    const skin = lerpColor(kit.dye(1), look.ink, 0.34);
    const seal: Dot[] = [[-0.5, -0.36], [-0.34, -0.46], [-0.18, -0.62], [-0.12, -0.96], [-0.04, -1.2], [0.12, -1.27], [0.24, -1.17], [0.25, -1.0], [0.2, -0.72], [0.2, -0.42], [0.0, -0.34], [-0.3, -0.34]];
    pen.limb(skin, [[-0.42, -0.4], [-0.56, -0.44], [-0.62, -0.56]], [0.05, 0.05, 0.03]);
    pen.limb(skin, [[-0.44, -0.4], [-0.6, -0.38], [-0.68, -0.44]], [0.05, 0.05, 0.03]);
    pen.blob(skin, seal);
    pen.blob(light(look, skin, 0.4), [[0.2, -0.98], [0.1, -0.96], [0.02, -0.7], [0.04, -0.44], [0.16, -0.42], [0.18, -0.7]], 0);
    crayon(pen, kit, look.ink, (c) => traceSmooth(c, seal), [-0.5, -1.3, 0.8, 1], (u, v) => Math.max(0, 0.9 - u * 1.7) * 0.8 + v * 0.2);
    // The bar
    const bar: Dot[] = [[-0.36, -1.36], [-0.32, -1.04], [-0.02, -0.82], [0.32, -0.92], [0.5, -1.2], [0.48, -1.42]];
    pen.curve(look.ink, 0.088, bar);
    pen.curve(lerpColor(kit.paper, look.ink, 0.3), 0.056, bar);
    pen.curve(kit.paper, 0.014, bar.map(([x, y]): Dot => [x - 0.012, y - 0.012]));
    for (const [hand, from] of [[[-0.3, -1.0], [-0.1, -0.74]], [[0.38, -0.98], [0.18, -0.72]]] as Dot[][]) pen.limb(skin, [from, between(from, hand, 0.55), hand], [0.07, 0.06, 0.055]);
    pen.disc(look.ink, 0.12, -1.13, 0.022, 0.026);
    pen.disc(kit.paper, 0.127, -1.138, 0.007);
    pen.blob(light(look, skin, 0.4), [[0.14, -1.08], [0.22, -1.13], [0.31, -1.08], [0.28, -1.0], [0.18, -1.0]]);
    pen.ball(look.ink, 0.27, -1.1, 0.03, 0.022);
    for (const d of [-0.03, 0, 0.03]) pen.line(look.ink, 0.008, [0.22, -1.05 + d * 0.4], [0.38, -1.04 + d]);
    pen.at(0.08, -1.27, 0.09, (p) => HATS.top(look.ink, kit.dye(0))(p), 0.1);
  },
  (pen, kit) => { // Somebody very small carries the sofa
    const { look } = kit;
    const sofa = kit.dye(0);
    const deepSofa = deep(look, sofa, 0.26);
    pen.at(0, -0.02, 1, (p) => {
      p.box(sofa, -0.5, -1.18, 1.0, 0.42, [0.12, 0.12, 0, 0]);
      for (let i = 0; i < 4; i++) p.disc(kit.dye(2), -0.36 + i * 0.24, -1.03, 0.022);
      crayon(p, kit, look.ink, null, [-0.48, -1.0, 0.96, 0.22], (_, v) => v * 0.8);
      guest(p, kit, 1, -0.14, -0.56, 0.62, { hip: [0, -0.28], neck: [0, -0.6], nod: 0.08, hands: [[-0.1, -0.4], [0.1, -0.4]], feet: [[-0.06, 0], [0.08, 0]], arms: [1, -1] }, { mood: 'calm', lap: (q) => { q.poly(kit.dye(1), [[-0.16, -0.5], [0, -0.44], [0.16, -0.5], [0.16, -0.33], [0, -0.28], [-0.16, -0.33]]); q.line(look.ink, 0.014, [0, -0.44], [0, -0.28]); } }, { cut: 'dress', style: 1, specs: true, beard: 0, hair: lerpColor(look.ink, look.pale, 0.8) });
      p.at(0.22, -0.74, 1, (q) => { // and the cat
        q.ball(look.ink, 0, -0.06, 0.14, 0.07);
        q.ball(look.ink, 0.1, -0.12, 0.056, 0.05);
        for (const x of [0.07, 0.13]) q.poly(look.ink, [[x - 0.02, -0.15], [x + 0.005, -0.21], [x + 0.022, -0.15]]);
        q.arc(kit.paper, 0.009, 0.085, -0.125, 0.012, 0, Math.PI);
        q.arc(kit.paper, 0.009, 0.12, -0.125, 0.012, 0, Math.PI);
      });
      p.box(sofa, -0.42, -0.78, 0.84, 0.16, 0.05);
      p.line(deepSofa, 0.014, [0, -0.77], [0, -0.63]);
      for (const side of [-1, 1]) p.box(sofa, side * 0.52 - 0.09, -0.98, 0.18, 0.4, 0.08);
      for (const side of [-1, 1]) p.line(look.ink, 0.045, [side * 0.46, -0.58], [side * 0.48, -0.5]);
      for (let i = 0; i < 9; i++) p.poly(kit.dye(2), [[-0.42 + i * 0.094, -0.62], [-0.33 + i * 0.094, -0.62], [-0.375 + i * 0.094, -0.54]]);
    });
    const skin = lerpColor(kit.dye(1), look.ink, 0.3);
    for (const side of [-1, 1]) {
      pen.limb(skin, [[side * 0.06, -0.24], [side * 0.2, -0.36], [side * 0.15, -0.56]], [0.022, 0.02, 0.018]);
      pen.limb(skin, [[side * 0.07, -0.2], [side * 0.2, -0.22], [side * 0.28, -0.08]], [0.02, 0.018, 0.014]);
      pen.limb(skin, [[side * 0.05, -0.14], [side * 0.16, -0.14], [side * 0.13, 0.0]], [0.028, 0.026, 0.02]);
    }
    pen.blob(skin, [[-0.1, -0.1], [-0.11, -0.22], [0, -0.3], [0.11, -0.22], [0.1, -0.1], [0, -0.05]]);
    for (const y of [-0.2, -0.13]) pen.curve(kit.paper, 0.018, [[-0.095, y], [0, y + 0.03], [0.095, y]]);
    pen.ball(skin, 0, -0.35, 0.095, 0.085);
    for (const side of [-1, 1]) {
      pen.ball(kit.paper, side * 0.036, -0.37, 0.026);
      pen.disc(look.ink, side * 0.034, -0.368, 0.012);
      pen.curve(look.ink, 0.014, [[side * 0.03, -0.42], [side * 0.07, -0.5], [side * 0.12, -0.49]]);
    }
    pen.at(0, -0.355, 0.1, curls(kit.dye(2), 0.92));
  },
  (pen, kit) => { // Two baskets and all the children
    const { look } = kit;
    hero(pen, kit, { hip: [0, -0.52], neck: [0, -0.85], hands: [[-0.22, -1.17], [0.22, -1.17]], feet: [[-0.19, 0], [0.19, 0]], arms: [-1, 1], legs: [1, -1], woman: true, bulk: 1.2, suit: kit.dye(1), trim: kit.dye(2), motif: 2, wear: who(kit, 0, { style: 4 }), mood: 'laugh' });
    pen.line(look.ink, 0.06, [-0.52, -1.18], [0.52, -1.18]);
    pen.line(kit.dye(2), 0.032, [-0.52, -1.18], [0.52, -1.18]);
    for (const side of [-1, 1]) {
      guest(pen, kit, side < 0 ? 1 : 2, side * 0.44, -0.94, 0.56, { hands: side < 0 ? [[-0.24, -0.96], [0.13, -0.5]] : [[-0.13, -0.5], [0.24, -0.96]], arms: side < 0 ? [-1, -1] : [1, 1] }, { mood: side < 0 ? 'laugh' : 'open' }, { child: true });
      const basket: Dot[] = [[side * 0.44 - 0.17, -1.22], [side * 0.44 + 0.17, -1.22], [side * 0.44 + 0.12, -0.96], [side * 0.44 - 0.12, -0.96]];
      pen.poly(kit.dye(2), basket);
      for (let j = 0; j < 3; j++) for (let i = 0; i < 5; i++) if ((i + j) % 2) pen.flat(deep(look, kit.dye(2), 0.4), side * 0.44 - 0.13 + i * 0.054, -1.19 + j * 0.07, 0.05, 0.06);
      pen.line(look.ink, 0.02, basket[0], basket[1]);
    }
  },
  (pen, kit) => { // Grandmother takes the elephant for a walk
    const { look } = kit;
    const skin = lerpColor(kit.dye(1), look.pale, 0.25);
    const dark = deep(look, skin, 0.3);
    guest(pen, kit, 1, -0.08, 0, 0.74, { face: 0.3, hands: [[-0.2, -0.4], [0.19, -1.04]], arms: [1, 1] }, { mood: 'smile', hat: HATS.straw(kit.dye(2), kit.dye(0)), held: [(p) => { p.box(kit.dye(0), -0.1, 0.03, 0.2, 0.15, 0.03); p.arc(look.ink, 0.016, 0, 0.03, 0.05, Math.PI, TAU); }, null] }, { cut: 'coat', style: 1, specs: true, beard: 0, hair: lerpColor(look.ink, look.pale, 0.8) });
    pen.at(0.04, -0.78, 1, (p) => {
      p.limb(dark, [[-0.46, -0.46], [-0.58, -0.4], [-0.6, -0.26]], [0.02, 0.016, 0.02]);
      for (const [a, b] of [[[-0.3, -0.24], [-0.44, 0.02]], [[0.24, -0.24], [0.36, 0.03]]] as Dot[][]) p.limb(dark, [a, b], [0.09, 0.085]);
      const body: Dot[] = [[-0.5, -0.34], [-0.38, -0.66], [0, -0.76], [0.34, -0.66], [0.44, -0.4], [0.3, -0.18], [0, -0.13], [-0.36, -0.16]];
      p.limb(skin, [[-0.02, -0.24], [0, 0.0]], [0.1, 0.09]);
      p.blob(skin, body);
      crayon(p, kit, look.ink, (c) => traceSmooth(c, body), [-0.5, -0.76, 0.96, 0.64], (_, v) => Math.max(0, v - 0.4) * 1.1);
      p.limb(skin, [[0.42, -0.5], [0.6, -0.42], [0.62, -0.6], [0.52, -0.74]], [0.085, 0.06, 0.045, 0.04]);
      p.ball(skin, 0.34, -0.55, 0.2, 0.19);
      p.blob(light(look, skin, 0.24), [[0.24, -0.72], [0.02, -0.74], [-0.04, -0.52], [0.06, -0.38], [0.22, -0.44]]);
      p.ball(kit.paper, 0.4, -0.58, 0.034);
      p.disc(look.ink, 0.405, -0.57, 0.016);
      p.limb(kit.paper, [[0.44, -0.42], [0.54, -0.33], [0.6, -0.34]], [0.024, 0.02, 0.01]);
      p.poly(kit.dye(0), [[-0.26, -0.72], [0.0, -0.77], [0.0, -0.5], [-0.28, -0.46]]);
      for (let i = 0; i < 4; i++) p.ball(kit.dye(2), -0.26 + i * 0.086, -0.46 - i * 0.013, 0.026);
      star(p, kit.dye(2), -0.13, -0.61, 0.07);
    }, -0.1);
  },
  (pen, kit) => { // Six in a tower
    const { look } = kit;
    const place = (k: number, x: number, y: number, pose: Partial<Pose>, extra: Extras = {}) => {
      const suit = kit.dye(k);
      guest(pen, kit, k % 3, x, y, 0.6, pose, extra, { cut: 'trousers', top: suit, low: suit, trim: kit.dye(k + 1), cloth: (k * 2 + 1) % 6, style: [0, 1, 4, 8, 5, 3][k], beard: 0, wide: 1.25, specs: false });
    };
    const STURDY: Partial<Pose> = { hip: [0, -0.46], hands: [[-0.11, -0.5], [0.11, -0.5]], feet: [[-0.1, 0], [0.1, 0]], arms: [1, -1] };
    for (const [k, x] of [-0.38, 0, 0.38].entries()) place(k, x, 0, STURDY, { mood: k === 1 ? 'sour' : 'calm' });
    for (const [k, x] of [-0.19, 0.19].entries()) place(k + 3, x, -0.485, STURDY, { mood: 'smile' });
    place(5, 0, -0.97, { hands: [[-0.27, -0.86], [0.28, -0.7]], feet: [[-0.03, 0], [0.22, -0.2]], arms: [-1, -1], legs: [0, -1] }, { mood: 'laugh', held: [(p) => {
      p.line(look.ink, 0.024, [0, 0.06], [0, -0.16]);
      p.form(kit.dye(1), (c) => { c.moveTo(-0.24, -0.06); c.bezierCurveTo(-0.19, -0.28, 0.19, -0.28, 0.24, -0.06); c.quadraticCurveTo(0.16, -0.11, 0.08, -0.06); c.quadraticCurveTo(0, -0.11, -0.08, -0.06); c.quadraticCurveTo(-0.16, -0.11, -0.24, -0.06); c.closePath(); });
    }, null] });
  },
  (pen, kit) => { // Today he carries the horse
    const { look } = kit;
    const coat = kit.dye(2);
    const [dark, mane] = [deep(look, coat, 0.3), look.ink];
    hero(pen, kit, { hip: [0, -0.5], neck: [0, -0.82], hands: [[-0.3, -0.7], [0.3, -0.7]], feet: [[-0.2, 0], [0.2, 0]], arms: [1, -1], legs: [1, -1], bulk: 1.12, suit: kit.dye(0), trim: kit.paper, motif: 3, wear: who(kit, 0, { style: 0 }), mood: 'smile', hat: curls(who(kit, 0).hair, 0.9) });
    pen.at(0, -1.1, 1, (p) => {
      p.limb(mane, [[-0.42, -0.14], [-0.6, -0.12], [-0.62, 0.14]], [0.03, 0.05, 0.02]);
      for (const [a, b, c, far] of [[[-0.28, -0.04], [-0.38, 0.12], [-0.28, 0.32], 1], [[0.26, -0.04], [0.4, 0.12], [0.32, 0.34], 1], [[-0.34, -0.06], [-0.46, 0.14], [-0.38, 0.36], 0], [[0.2, -0.04], [0.3, 0.14], [0.22, 0.36], 0]] as const) {
        p.limb(far ? dark : coat, [[a[0], a[1]], [b[0], b[1]], [c[0], c[1]]], [0.07, 0.042, 0.03]);
        p.ball(look.ink, c[0], c[1] + 0.02, 0.036, 0.03);
      }
      const body: Dot[] = [[-0.44, -0.12], [-0.34, -0.26], [0, -0.24], [0.28, -0.28], [0.36, -0.12], [0.24, 0.05], [-0.1, 0.06], [-0.36, 0.04]];
      p.limb(coat, [[0.26, -0.14], [0.4, -0.3], [0.42, -0.44]], [0.12, 0.09, 0.07]);
      p.blob(coat, body);
      crayon(p, kit, look.ink, (c) => traceSmooth(c, body), [-0.44, -0.28, 0.8, 0.34], (_, v) => Math.max(0, v - 0.35) * 1.1);
      p.blob(mane, [[0.24, -0.26], [0.28, -0.42], [0.38, -0.54], [0.42, -0.5], [0.36, -0.36], [0.32, -0.22]]);
      p.blob(coat, [[0.36, -0.5], [0.46, -0.52], [0.58, -0.36], [0.58, -0.28], [0.5, -0.28], [0.4, -0.38]]);
      p.poly(coat, [[0.36, -0.49], [0.37, -0.59], [0.43, -0.51]]);
      p.arc(look.ink, 0.014, 0.46, -0.43, 0.02, 0.1 * Math.PI, 0.9 * Math.PI);
      p.disc(look.ink, 0.56, -0.33, 0.01);
      p.line(kit.dye(0), 0.02, [0.54, -0.42], [0.49, -0.29]);
      p.limb(kit.dye(0), [[0.4, -0.55], [0.38, -0.66], [0.46, -0.7]], [0.02, 0.04, 0.012]);
      p.poly(kit.dye(1), [[-0.16, -0.27], [0.12, -0.27], [0.14, -0.06], [-0.18, -0.06]]);
      star(p, kit.paper, -0.02, -0.16, 0.06);
    });
  },
  (pen, kit) => { // The bear had no chance
    const { look } = kit;
    const fur = lerpColor(kit.dye(2), look.ink, 0.42);
    const pale = lerpColor(fur, look.pale, 0.42);
    pen.at(0.3, 0, 1, (p) => {
      p.blob(fur, [[-0.24, 0.0], [-0.28, -0.44], [-0.2, -0.76], [0.04, -0.86], [0.26, -0.74], [0.34, -0.4], [0.3, 0.0]]);
      crayon(p, kit, look.ink, null, [-0.2, -0.76, 0.5, 0.74], (u) => Math.max(0, u - 0.4) * 1.1);
      p.disc(pale, -0.02, -0.4, 0.17, 0.26);
      for (const x of [-0.16, 0.18]) { p.ball(fur, x, -1.16, 0.075); p.disc(pale, x, -1.15, 0.04); }
      p.ball(fur, 0, -0.98, 0.23, 0.21);
      p.ball(pale, -0.06, -0.92, 0.1, 0.08);
      p.ball(look.ink, -0.08, -0.96, 0.034, 0.024);
      p.arc(look.ink, 0.014, -0.06, -0.86, 0.04, 1.15 * Math.PI, 1.9 * Math.PI);
      for (const x of [-0.13, 0.05]) p.disc(look.ink, x, -1.03, 0.018, 0.022);
      p.poly(kit.dye(0), [[0, -0.76], [-0.13, -0.83], [-0.13, -0.69]]);
      p.poly(kit.dye(0), [[0, -0.76], [0.13, -0.83], [0.13, -0.69]]);
    });
    pen.box(kit.dye(2), -0.6, -0.26, 0.34, 0.26, 0.02);
    guest(pen, kit, 0, -0.42, -0.26, 0.86, { hip: [0, -0.4], neck: [0.05, -0.72], face: 0.7, hands: [[0.02, -0.4], [0.33, -0.7]], feet: [[-0.06, 0], [0.12, 0]], arms: [1, -1], legs: [-1, -1] }, { mood: 'smile' }, { child: true, style: 3, cut: 'dress', top: kit.dye(0), trim: kit.paper, cloth: 2 });
    pen.limb(fur, [[0.12, -0.66], [0.2, -0.5], [-0.02, -0.66]], [0.08, 0.072, 0.056]);
    pen.ball(fur, -0.07, -0.7, 0.068);
    pen.ball(kit.wears[0].skin, -0.11, -0.72, 0.032);
    pen.box(kit.dye(1), -0.3, -0.48, 0.52, 0.06, 0.01);
    pen.poly(kit.paper, [[-0.28, -0.43], [0.2, -0.43], [0.18, -0.28], [0.12, -0.34], [0.05, -0.27], [-0.03, -0.34], [-0.11, -0.27], [-0.19, -0.34], [-0.26, -0.28]]);
    for (const x of [-0.2, 0.12]) pen.line(look.ink, 0.05, [x, -0.26], [x, 0]);
    effort(pen, kit, -0.08, -0.74, 0.16);
  },
  (pen, kit) => { // The arms have a day off
    const { look } = kit;
    const wear = who(kit, 0, { style: 7 });
    const { skin } = wear;
    const suit = kit.dye(0);
    const chest: Dot[] = [[-0.5, 0.14], [-0.54, -0.3], [-0.4, -0.56], [-0.14, -0.66], [0.14, -0.66], [0.4, -0.56], [0.54, -0.3], [0.5, 0.14]];
    pen.blob(skin, chest);
    pen.clip((c) => traceSmooth(c, chest), () => {
      pen.facet(suit, [-0.6, -0.34], [0, -0.24], [0.6, -0.34], [0.6, 0.3], [-0.6, 0.3]);
      pen.facet(suit, [0.12, -0.8], [0.28, -0.8], [0.36, -0.2], [0.1, -0.2]);
      for (let k = -4; k < 5; k++) pen.facet(kit.paper, [k * 0.13, -0.24], [k * 0.13 + 0.05, -0.24], [k * 0.13 + 0.05, 0.3], [k * 0.13, 0.3]);
    });
    crayon(pen, kit, look.ink, (c) => traceSmooth(c, chest), [-0.54, -0.66, 1.08, 0.8], (u) => Math.max(0, u - 0.55) * 1.5);
    pen.limb(skin, [[0, -0.5], [0, -0.74]], [0.16, 0.15]);
    for (const side of [-1, 1]) pen.limb(skin, [[side * 0.44, -0.4], [side * 0.5, -0.16], [side * 0.26, -0.02], [side * -0.16, -0.12]], [0.13, 0.12, 0.1, 0.07]);
    pen.ball(skin, 0.2, -0.13, 0.075, 0.06);
    pen.at(0, -0.98, 0.31, (p) => {
      drawHead(p, wear, 0, false, 'smile');
      for (const side of [-1, 1]) p.line(wear.hair, 0.13, [side * 0.2, -0.26], [side * 0.5, -0.3]);
      for (const side of [-1, 1]) {
        p.line(look.ink, 0.05, [side * 1.42, 0.04], [side * 1.42, 0.62]);
        p.limb(wear.hair, [[side * 0.04, 0.4], [side * 0.5, 0.58], [side * 1.06, 0.44], [side * 1.5, 0.12], [side * 1.52, -0.22], [side * 1.24, -0.26], [side * 1.2, -0.02]], [0.13, 0.19, 0.16, 0.12, 0.09, 0.07, 0.045]);
      }
    });
    for (const side of [-1, 1]) dumbbell(pen, kit, side * 0.44, -0.74, 0.2, 0.09);
  },
  (pen, kit) => { // Four cannonballs and a cup of tea
    const { look } = kit;
    for (const [x, y, r] of [[-0.4, -1.12, 0.095], [-0.2, -1.36, 0.1], [0.12, -1.42, 0.095], [0.36, -1.22, 0.1]]) {
      const iron = deep(look, kit.dye(1), 0.42);
      pen.ball(iron, x, y, r);
      crayon(pen, kit, kit.paper, (c) => c.arc(x, y, r, 0, TAU), [x - r, y - r, r * 2, r * 2], (u, v) => Math.max(0, 0.9 - Math.hypot(u - 0.3, v - 0.28) * 2.2));
    }
    hero(pen, kit, { hip: [0, -0.52], neck: [0, -0.84], hands: [[-0.36, -0.88], [0.27, -0.62]], feet: [[-0.16, 0], [0.16, 0]], arms: [-1, -1], legs: [0, 0], woman: true, bulk: 1.06, suit: kit.dye(2), trim: kit.dye(0), motif: 3, wear: who(kit, 0, { style: 9 }), mood: 'calm', face: 0.2 });
    pen.at(0.3, -0.68, 1, (p) => {
      p.ball(kit.paper, 0, 0.03, 0.12, 0.024);
      p.form(kit.paper, (c) => { c.moveTo(-0.07, -0.09); c.bezierCurveTo(-0.07, 0.03, 0.07, 0.03, 0.07, -0.09); c.closePath(); });
      p.arc(look.ink, 0.016, 0.08, -0.05, 0.03, -1.4, 1.4);
      for (const x of [-0.02, 0.025]) p.curve(look.ink, 0.011, [[x, -0.12], [x + 0.02, -0.16], [x - 0.01, -0.2], [x + 0.015, -0.24]]);
    });
  },
];

/** Ornament frame of a sheet, [half width, top, bottom] of its inner edge */
function frame(pen: Pen, kit: Kit, kind: number, w: number, top: number, low: number) {
  const { look } = kit;
  const b = 0.115;
  const one = kit.dye(kind);
  const two = kit.dye(kind + 1);
  pen.form(one, (c) => {
    c.rect(-w - b, top - b, (w + b) * 2, low - top + b * 2);
    c.moveTo(-w, top);
    c.lineTo(-w, low);
    c.lineTo(w, low);
    c.lineTo(w, top);
    c.closePath();
  });
  const m = b / 2;
  const mark = (x: number, y: number, turn: number, i: number) => pen.at(x, y, 1, (p) => {
    if (kind % 5 === 0) p.disc(i % 2 ? kit.paper : two, 0, 0, 0.028);
    else if (kind % 5 === 1) p.facet(i % 2 ? two : kit.paper, [-0.05, 0], [0, -0.035], [0.05, 0], [0, 0.035]);
    else if (kind % 5 === 2) p.curve(kit.paper, 0.02, [[-0.058, 0.02], [-0.02, -0.03], [0.02, 0.03], [0.058, -0.02]]);
    else if (kind % 5 === 3) star(p, i % 2 ? kit.paper : two, 0, 0, 0.042, 0, 0);
    else { p.facet(two, [-0.05, 0.035], [-0.012, -0.035], [0.012, 0.035]); p.facet(kit.paper, [0.0, 0.035], [0.038, -0.035], [0.05, 0.035]); }
  }, turn);
  const [nx, ny] = [11, 15];
  for (let i = 1; i < nx; i++) for (const y of [top - m, low + m]) mark(-w + (i / nx) * w * 2, y, 0, i);
  for (let i = 1; i < ny; i++) for (const side of [-1, 1]) mark(side * (w + m), top + (i / ny) * (low - top), Math.PI / 2, i);
  for (const side of [-1, 1]) for (const y of [top - m, low + m]) {
    pen.box(two, side * (w + m) - 0.075, y - 0.075, 0.15, 0.15, 0.02);
    for (let i = 0; i < 4; i++) pen.facet(kit.paper, [side * (w + m), y], [side * (w + m) + Math.cos(i * 1.571 + 0.4) * 0.062, y + Math.sin(i * 1.571 + 0.4) * 0.062], [side * (w + m) + Math.cos(i * 1.571 + 1.17) * 0.062, y + Math.sin(i * 1.571 + 1.17) * 0.062]);
    pen.disc(look.ink, side * (w + m), y, 0.014);
  }
}

/** What hangs, shines or stands behind the figures */
function backdrop(pen: Pen, kit: Kit, kind: number, w: number, top: number, low: number) {
  const { look, back, ray, floor } = kit;
  pen.flat(back, -w, top, w * 2, low - top);
  if (kind % 4 === 0) {
    const end = (i: number): Dot => [Math.cos((i / 18) * TAU) * 3, -0.86 + Math.sin((i / 18) * TAU) * 3];
    for (let i = 0; i < 18; i += 2) pen.facet(ray, [0, -0.86], end(i), end(i + 1));
  }
  if (kind % 4 === 1) {
    for (const [r, color] of [[0.78, ray], [0.66, back], [0.57, ray]] as const) pen.disc(color, 0, -0.92, r);
    for (const [x, y, r] of [[-0.52, top + 0.13, 0.05], [0.5, top + 0.18, 0.06], [-0.5, -0.36, 0.045], [0.53, -0.42, 0.05]]) star(pen, ray, x, y, r, 0, 0);
  }
  if (kind % 4 === 2) for (let i = -7; i < 7; i++) if (i % 2) pen.flat(ray, i * 0.1, top, 0.1, low - top);
  if (kind % 4 === 3) for (let j = 0; j < 10; j++) for (let i = -3; i < 4; i++) pen.facet(ray, [i * 0.2 + (j % 2) * 0.1 - 0.05, top + j * 0.17 + 0.08], [i * 0.2 + (j % 2) * 0.1, top + j * 0.17], [i * 0.2 + (j % 2) * 0.1 + 0.05, top + j * 0.17 + 0.08], [i * 0.2 + (j % 2) * 0.1, top + j * 0.17 + 0.16]);
  crayon(pen, kit, look.ink, null, [-w, top, w * 2, low - top], (u, v) => Math.max(0, Math.hypot((u - 0.5) * 1.1, (v - 0.44) * 0.95) - 0.34) * 1.5);
  // Stage
  pen.flat(floor, -w, -0.12, w * 2, low + 0.12);
  pen.line(look.ink, 0.014, [-w, -0.12], [w, -0.12]);
  crayon(pen, kit, look.ink, null, [-w, -0.12, w * 2, low + 0.12], (u, v) => 0.75 - Math.abs(u - 0.5) * 0.6 - v * 0.5);
  if (kind % 3 !== 1) { // Curtain
    const cloth = kit.dye(kind % 3 ? 1 : 0);
    for (const side of [-1, 1]) {
      const shape: Dot[] = [[side * w, top], [side * w * 0.3, top], [side * w * 0.52, top + 0.2], [side * w * 0.8, top + 0.42], [side * w, top + 0.56]];
      pen.poly(cloth, shape);
      for (const t of [0.35, 0.65]) pen.line(look.ink, 0.011, between(shape[0], shape[1], t + 0.2), between(shape[4], shape[3], t));
      pen.line(kit.dye(2), 0.028, shape[1], shape[2], shape[3], shape[4]);
    }
  }
}

// scheme-mode: semantic — bg tints wall and paper, foregrounds are the inks of the press
export const lithoStrongmanShow: PatternGenerator = {
  name: 'litho-strongman-show',
  displayName: 'Litho Strongman Show',
  description:
    'Old printed sheets of a circus show, without a single word: a strong woman lifts a piano with its pianist, a strong man needs both arms for a kitten, a seal bends iron and a flea carries the sofa. Crayon grain, colours that miss their place.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const figureSize = getParam(options, paramDefs, 'figureSize');
    const crayonGrain = getParam(options, paramDefs, 'crayonGrain');
    const feats = Math.round(getParam(options, paramDefs, 'feats'));

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.38 * figureSize, 100);
    const [slideX, slideY, firstFeat, firstInk] = rolls(forkRand(rand), 4);
    const crumbs = rolls(forkRand(rand), 3 * 2600);
    const sheetAt = forkPlaces(rand);
    const wearAt = forkPlaces(rand);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];

    const colors = single ? [look.brights[0], look.brights[1], toned(look, look.brights[0], 0.72)] : look.brights;
    const level = (color: string) => Math.log(lightness(color) / lightness(ink)) / Math.max(0.05, Math.log(lightness(pale) / lightness(ink)));
    const inks = colors.map((color) => toned(look, color, Math.max(night ? 0.46 : 0.38, Math.min(0.7, level(color)))));
    const paper = single ? lerpColor(pale, bg, 0.2) : lerpColor(lerpColor(pale, near(look, 44, 0.8), 0.14), bg, night ? 0.16 : 0.1);
    const wall = night ? lerpColor(bg, pale, 0.08) : lerpColor(lerpColor(bg, ink, 0.3), near(look, 28, 0.5), single ? 0 : 0.3);
    const wallPen = new Pen(ctx, look, unit, 0.014);

    // A wall of boards
    const [w, h] = [0.6, 1.9];
    const board = 0.36;
    for (let i = Math.floor(-halfY / board) - 2; i * board < halfY + board; i++) {
      const [a, b] = rolls(sheetAt(i, 0, 7), 2);
      const y = (i + slideY) * board;
      wallPen.flat(lerpColor(wall, ink, 0.04 + a * 0.12), -halfX - 0.1, y, halfX * 2 + 0.2, board + 0.01);
      wallPen.line(lerpColor(wall, ink, 0.4), 0.014, [-halfX - 0.1, y], [halfX + 0.1, y]);
      wallPen.curve(lerpColor(wall, ink, 0.2), 0.008, [[-halfX - 0.1, y + 0.12 + b * 0.1], [0, y + 0.1 + a * 0.12], [halfX + 0.1, y + 0.14 + b * 0.1]]);
    }

    // Sheets in columns, each column pushed up or down
    const [stepX, stepY] = [1.5, 2.24];
    const spots: { x: number; y: number; own: number[]; col: number; row: number }[] = [];
    for (let col = Math.floor(-halfX / stepX) - 2; (col + slideX - 1) * stepX < halfX + 0.4; col++) for (let row = Math.floor(-halfY / stepY) - 3; (row + slideY - 1.6) * stepY < halfY + 0.4; row++) {
      const own = rolls(sheetAt(col, row), 9);
      const push = wrap(col * 0.38 + slideX, 1);
      const [x, y] = [(col + slideX) * stepX + (own[0] - 0.5) * 0.14, (row + slideY + push) * stepY + (own[1] - 0.5) * 0.12];
      if (Math.abs(x) < halfX + 0.95 && Math.abs(y) < halfY + 1.35) spots.push({ x, y, own, col, row });
    }
    spots.sort((a, b) => a.own[2] - b.own[2]);
    const slip = crayonGrain * 0.012 + 0.011;
    for (const { x, y, own, col, row } of spots) {
      const kind = wrap(col * 3 + row * 4 + Math.floor(firstFeat * FEATS.length), feats);
      const style = wrap(col * 2 + row * 3 + Math.floor(own[3] * 2), 5);
      const shift = wrap(col * 2 + row + Math.floor(firstInk * inks.length), inks.length);
      const order = inks.map((_, i) => inks[wrap(i * (inks.length % 2 ? 2 : 1) + shift, inks.length)]);
      const yellow = single ? lerpColor(ink, pale, 0.74) : near(look, 46, night ? 0.66 : 0.72);
      // Three bright inks: two of the palette and a warm yellow
      const trio = [order[0], order.find((color) => apart(color, order[0]) > 90) ?? order[order.length - 1], yellow];
      const tint = order.find((color) => apart(color, trio[0]) > 70 && apart(color, trio[1]) > 70) ?? order[order.length - 1];
      const back = night ? lerpColor(toned(look, tint, 0.3), bg, 0.3) : lerpColor(toned(look, tint, 0.8), paper, 0.35);
      const kit: Kit = {
        look,
        paper,
        back,
        ray: night ? lerpColor(back, tint, 0.24) : lerpColor(back, tint, 0.3),
        floor: night ? lerpColor(back, ink, 0.34) : lerpColor(toned(look, tint, 0.56), paper, 0.14),
        dye: (k) => trio[wrap(k, 3)],
        wears: [0, 1, 2].map((k) => wearOf(look, wearAt(col, row, k), back, inks)),
        grain: crayonGrain * 1.5,
        crumbs,
        crumb: unit * 0.0082,
      };
      const pen = new Pen(ctx, look, unit, 0.0125, polar(slip, own[4] * TAU));
      const [top, low] = [-1.62, 0.16];
      const [pw, pt, pl] = [w + 0.115 + 0.055, top - 0.115 - 0.055, low + 0.115 + 0.055];
      pen.at(x, y + h * 0.38, 1, (p) => {
        const steady = new Pen(ctx, look, unit, 0.0125);
        const corner = own[5] < 0.6 ? 0.13 + own[6] * 0.1 : 0;
        const sheet: Dot[] = [[-pw, pt], [pw - corner, pt], [pw, pt + corner], [pw, pl], [-pw, pl]];
        steady.facet(withAlpha(ink, 0.34), ...sheet.map(([a, b]): Dot => [a + 0.045, b + 0.055]));
        steady.poly(paper, sheet);
        p.clip((c) => { for (const [i, point] of sheet.entries()) c[i ? 'lineTo' : 'moveTo'](...point); c.closePath(); }, () => {
          p.clip((c) => c.rect(-w, top, w * 2, low - top), () => {
            backdrop(p, kit, wrap(kind + row, 12), w, top, low);
            FEATS[kind](p, kit);
          });
          frame(p, kit, style, w, top, low);
          // Where the crayon did not reach, the paper shows
          crayon(p, kit, paper, null, [-pw, pt, pw * 2, pl - pt], (u, v) => 0.1 + 0.16 * (0.5 + 0.5 * Math.sin(u * 9 + own[7] * 6) * Math.sin(v * 7 + own[8] * 6)));
          // Folds of the sheet
          p.line(withAlpha(pale, night ? 0.1 : 0.3), 0.012, [-pw, (pt + pl) / 2], [pw, (pt + pl) / 2]);
        });
        if (corner) {
          steady.poly(lerpColor(paper, ink, 0.16), [[pw - corner, pt], [pw, pt + corner], [pw - corner * 0.9, pt + corner * 1.05]]);
        }
        for (const side of corner ? [-1] : [-1, 1]) steady.ball(yellow, side * (pw - 0.045), pt + 0.045, 0.02);
      }, (own[0] - 0.5) * 0.1);
    }
    ctx.restore();
  },
};
