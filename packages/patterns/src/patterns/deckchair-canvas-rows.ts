import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  contrastRatio,
  getParam,
  getStaticParamKeys,
  hexToRgb,
  lerpColor,
  randomizeDefaults,
  rgbToHsl,
  withAlpha,
} from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'chairSize', label: 'Chair Size', min: 0.75, max: 1.4, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'stripeMix', label: 'Stripe Mix (plain to wild)', min: 0.1, max: 1, step: 0.05, defaultValue: 0.75 },
  { type: 'slider', key: 'sunbathers', label: 'Sunbathers', min: 0.2, max: 1, step: 0.05, defaultValue: 0.55 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
/** Across the chair, up from the sand, and forward to the viewer, in metres. */
type Spot = readonly [number, number, number];
type Look = (spot: Spot) => [number, number];

/** One metre at chair size 1, as a share of the canvas's short side. */
const METRE = 0.305;
const COL = 1.34;
const ROW = 1.34;
/** The viewer looks down on the beach by this angle. */
const TILT = 0.42;
const HALF = 0.37;
const CLOTH = 0.325;
/** How far shadows run over the sand per metre of height. */
const SUN: Dot = [0.62, -0.18];

const pick = <T,>(items: readonly T[], roll: number): T => items[Math.min(items.length - 1, Math.floor(roll * items.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const mix = (a: number, b: number, t: number) => a + (b - a) * t;

interface Colors {
  gap: string;
  sand: string;
  ridge: string;
  shade: string;
  wood: string;
  woodDark: string;
  light: string;
  ink: string;
  brights: string[];
  skins: string[];
  hairs: string[];
}

// ── Drawing helpers ─────────────────────────────────────────────────────────

function path(ctx: Ctx, points: readonly Dot[], close = false) {
  ctx.beginPath();
  points.forEach(([x, y], i) => (i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
  if (close) ctx.closePath();
}

function fillPoly(ctx: Ctx, color: string, points: readonly Dot[]) {
  path(ctx, points, true);
  ctx.fillStyle = color;
  ctx.fill();
}

function bar(ctx: Ctx, color: string, width: number, points: readonly Dot[]) {
  path(ctx, points);
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.stroke();
}

function disc(ctx: Ctx, color: string, x: number, y: number, rx: number, ry = rx, turn = 0) {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.ellipse(x, y, rx, ry, turn, 0, TAU);
  ctx.fill();
}

/** Limb with a gap line around it, bent softly at the middle point. */
function limb(ctx: Ctx, color: string, gap: string, width: number, points: readonly Dot[]) {
  for (const [stroke, extra] of [[gap, 0.03], [color, 0]] as const) {
    ctx.strokeStyle = stroke;
    ctx.lineWidth = width + extra;
    ctx.beginPath();
    ctx.moveTo(...points[0]);
    for (let i = 1; i < points.length - 1; i++) {
      const [x, y] = points[i];
      const [px, py] = points[i - 1];
      const [nx, ny] = points[i + 1];
      ctx.lineTo(mix(px, x, 0.8), mix(py, y, 0.8));
      ctx.quadraticCurveTo(x, y, mix(x, nx, 0.2), mix(y, ny, 0.2));
    }
    ctx.lineTo(...points[points.length - 1]);
    ctx.stroke();
  }
}

// ── Canvas stripes ──────────────────────────────────────────────────────────

type Stripe = readonly [number, number, string];

/** Stripes from edge to edge, as [from, to, colour] with 0 at the left edge and 1 at the right. */
function weave(rand: Rand, stripeMix: number, colors: Colors): Stripe[] {
  const [kindRoll, a, b, c, d, wild, count] = rolls(rand, 7);
  const cloths = [...colors.brights, colors.light];
  const first = pick(colors.brights, a);
  const pale = contrastingColor(first, [colors.light, colors.ink], 1.5);
  const others = withoutColor(cloths, first).filter((color) => contrastRatio(color, first) >= 1.35);
  const second = wild < stripeMix && others.length > 0 ? pick(others, b) : pale;
  const rest = withoutColor(withoutColor(cloths, first), second);
  const third = contrastingColor(second, [pick(rest, c), first], 1.3);
  const fourth = contrastingColor(third, [pick(rest, d), pale], 1.3);
  const even = (n: number, tones: readonly string[]): Stripe[] =>
    Array.from({ length: n }, (_, i) => [i / n, (i + 1) / n, tones[i % tones.length]] as const);
  /** Widths from the left edge to the middle, then mirrored. */
  const mirrored = (parts: readonly (readonly [number, string])[]): Stripe[] => {
    const total = parts.reduce((sum, [w]) => sum + w, 0) * 2;
    const result: Stripe[] = [];
    let at = 0;
    for (const [w, tone] of parts) {
      result.push([at / total, (at + w) / total, tone], [1 - (at + w) / total, 1 - at / total, tone]);
      at += w;
    }
    return result;
  };
  const kinds: (() => Stripe[])[] = [
    () => even(7 + 2 * Math.floor(count * 2), [first, second]),
    () => even(5, [first, second]),
    () => mirrored([[1, first], [0.35, second], [0.35, first], [0.35, second], [1.1, first]]),
    () => mirrored([[0.6, third], [0.3, second], [1.5, first], [0.3, second], [0.45, third]]),
    () => even(9, [first, second, third, second]),
    () => mirrored([[1.5, first], [0.22, second], [0.22, first], [0.3, second], [0.5, third]]),
    () => even(13, [first, second]),
    () => {
      const steps = [1.6, 1.2, 0.9, 0.65, 0.45, 0.3];
      const total = steps.reduce((sum, w) => sum + w + 0.45, 0);
      let at = 0;
      return steps.flatMap((w, i) => {
        const from = at / total;
        at += w;
        const middle = at / total;
        at += 0.45;
        return [[from, middle, i % 2 ? third : first], [middle, at / total, second]] as Stripe[];
      });
    },
    () => mirrored([[0.5, fourth], [0.5, first], [0.5, second], [0.5, third], [0.5, fourth]]),
    () => [[0, 0.5, first], [0.5, 0.58, second], [0.58, 0.66, third], [0.66, 0.74, second], [0.74, 1, third]],
  ];
  return pick(kinds.slice(0, Math.max(1, Math.round(stripeMix * kinds.length))), kindRoll)();
}

// ── The chair ───────────────────────────────────────────────────────────────

interface Wind {
  /** How far the cloth is blown out. Negative values sag under somebody's weight. */
  belly: number;
  flap: number;
  phase: number;
}

const TOP: Spot = [0, 1.08, -0.6];
const KNEE: Spot = [0, 0.5, 0.56];

/** Side view of the hanging cloth, from the top bar (t = 0) to the front bar (t = 1). */
function sling(t: number): Dot {
  const s = 1 - t;
  const curve = (a: number, b: number, c: number, d: number) => s * s * s * a + 3 * s * s * t * b + 3 * s * t * t * c + t * t * t * d;
  return [curve(TOP[2], -0.34, 0.0, KNEE[2]), curve(TOP[1], 0.44, 0.02, KNEE[1])];
}

function clothSpot(w: number, t: number, wind: Wind): Spot {
  const [z, y] = sling(t);
  const [z2, y2] = sling(Math.min(1, t + 0.02));
  const [z1, y1] = sling(Math.max(0, t - 0.02));
  const length = Math.hypot(z2 - z1, y2 - y1) || 1;
  const ripple = wind.belly > 0 ? 0.25 * Math.sin(t * 7 + wind.phase + w * 3) : 0;
  const out = wind.belly * Math.sin(Math.PI * t) * (1 - (w / CLOTH) ** 2 * 0.75) * (1 + ripple);
  return [w, y + ((z2 - z1) / length) * out, z - ((y2 - y1) / length) * out];
}

const range = (from: number, to: number, steps: number) => Array.from({ length: steps + 1 }, (_, i) => mix(from, to, i / steps));

function drawCloth(ctx: Ctx, look: Look, stripes: readonly Stripe[], wind: Wind, colors: Colors, px: number) {
  const at = (w: number, t: number) => look(clothSpot(w, t, wind));
  const down = range(0, 1, 14);
  const across = range(-CLOTH, CLOTH, 6);
  const outline = [...down.map((t) => at(-CLOTH, t)), ...[...down].reverse().map((t) => at(CLOTH, t))];
  path(ctx, outline, true);
  ctx.strokeStyle = colors.gap;
  ctx.lineWidth = 0.05;
  ctx.stroke();

  // The loose end above the top bar flies in the wind.
  if (wind.flap > 0) {
    const flap = (w: number, k: number): Spot => {
      const wave = Math.sin(k * 3.4 + wind.phase + w * 6) * 0.05 * k;
      return [w + 0.06 * k, TOP[1] + 0.02 + wind.flap * (0.62 * k - 0.35 * k * k) + wave, TOP[2] - wind.flap * 0.5 * k];
    };
    const steps = range(0, 1, 5);
    path(ctx, [...steps.map((k) => look(flap(-CLOTH, k))), ...across.map((w) => look(flap(w, 1))), ...[...steps].reverse().map((k) => look(flap(CLOTH, k)))], true);
    ctx.strokeStyle = colors.gap;
    ctx.lineWidth = 0.05;
    ctx.stroke();
    for (const [from, to, color] of stripes) {
      const [a, b] = [mix(-CLOTH, CLOTH, from), mix(-CLOTH, CLOTH, to)];
      fillPoly(ctx, lerpColor(color, colors.ink, 0.2), [...steps.map((k) => look(flap(a, k))), ...[...steps].reverse().map((k) => look(flap(b, k)))]);
    }
  }

  for (const [from, to, color] of stripes) {
    // A hair wider than its share, so that no seam shows between two stripes.
    const [a, b] = [mix(-CLOTH, CLOTH, from), Math.min(CLOTH, mix(-CLOTH, CLOTH, to) + px * 0.6)];
    fillPoly(ctx, color, [...down.map((t) => at(a, t)), ...[...down].reverse().map((t) => at(b, t))]);
  }

  // Light on the upper part and on the front edge, shade in the fold.
  const band = (color: string, from: number, to: number, bow: number) => {
    const edge = (t: number, side: number) => across.map((w) => at(w, Math.max(0, Math.min(1, t + side * bow * (1 - (w / CLOTH) ** 2)))));
    fillPoly(ctx, color, [...edge(from, 1), ...edge(to, 1).reverse()]);
  };
  band(withAlpha(colors.light, 0.16), 0.9, 1, 0.05);
  band(withAlpha(colors.ink, 0.2), 0.42, 0.9, 0.05);
  band(withAlpha(colors.ink, 0.2), 0.56, 0.78, 0.04);
  for (const [t, strength] of [[0.035, 0.3], [0.965, 0.3]]) band(withAlpha(colors.ink, strength), t, t + 0.018, 0);
}

/** A round wooden rail with a darker underside. */
function rail(ctx: Ctx, from: Dot, to: Dot, colors: Colors, px: number, width = 0.058) {
  const w = Math.max(width, px * 1.5);
  bar(ctx, colors.gap, w + 0.034, [from, to]);
  bar(ctx, colors.woodDark, w, [from, to]);
  bar(ctx, colors.wood, w * 0.56, [[from[0] - w * 0.1, from[1] - w * 0.16], [to[0] - w * 0.1, to[1] - w * 0.16]]);
}

/** Where a spot's shadow falls on the sand. */
const onSand = ([w, y, z]: Spot, yaw: number): Spot => {
  // The sun stays where it is while the chair turns.
  const [dx, dz] = [SUN[0] * y, SUN[1] * y];
  return [w + dx * Math.cos(yaw) - dz * Math.sin(yaw), 0, z + dx * Math.sin(yaw) + dz * Math.cos(yaw)];
};

function chairLook(yaw: number, tip: (spot: Spot) => Spot = (spot) => spot): Look {
  const [cos, sin] = [Math.cos(yaw), Math.sin(yaw)];
  const [up, down] = [Math.cos(TILT), Math.sin(TILT)];
  return (spot) => {
    const [w, y, z] = tip(spot);
    return [w * cos + z * sin, -y * up + (z * cos - w * sin) * down];
  };
}

const BACK_FRAME: readonly [Dot, Dot] = [[-0.64, 1.13], [0.46, 0.02]];
const SEAT_FRAME: readonly [Dot, Dot] = [[-0.56, 0.02], [0.6, 0.53]];

function drawChair(ctx: Ctx, yaw: number, tip: ((spot: Spot) => Spot) | undefined, stripes: readonly Stripe[], wind: Wind, colors: Colors, px: number, sitter?: (look: Look) => void) {
  const look = chairLook(yaw, tip);
  const lay = chairLook(yaw);
  const shadowOf = (spot: Spot) => lay(onSand(tip ? tip(spot) : spot, yaw));
  const down = range(0, 1, 10);
  ctx.fillStyle = colors.shade;
  path(ctx, [...down.map((t) => shadowOf(clothSpot(-CLOTH, t, wind))), ...[...down].reverse().map((t) => shadowOf(clothSpot(CLOTH, t, wind)))], true);
  ctx.fill();
  for (const side of [-HALF, HALF]) {
    for (const [[z0, y0], [z1, y1]] of [BACK_FRAME, SEAT_FRAME]) bar(ctx, colors.shade, 0.06, [shadowOf([side, y0, z0]), shadowOf([side, y1, z1])]);
  }

  const near = Math.sin(yaw) > 0 ? -1 : 1;
  const side = (w: number, [[z0, y0], [z1, y1]]: readonly [Dot, Dot]) => rail(ctx, look([w, y0, z0]), look([w, y1, z1]), colors, px);
  const cross = (y: number, z: number) => rail(ctx, look([-HALF, y, z]), look([HALF, y, z]), colors, px, 0.05);
  cross(0.05, -0.5);
  rail(ctx, look([-near * HALF, 0.86, -0.38]), look([-near * HALF, 0.06, -0.5]), colors, px, 0.036);
  side(-near * HALF, SEAT_FRAME);
  side(-near * HALF, BACK_FRAME);
  cross(0.12, 0.36);
  cross(TOP[1] + 0.01, TOP[2]);
  drawCloth(ctx, look, stripes, wind, colors, px);
  rail(ctx, look([near * HALF, 0.86, -0.38]), look([near * HALF, 0.06, -0.5]), colors, px, 0.036);
  side(near * HALF, SEAT_FRAME);
  side(near * HALF, BACK_FRAME);
  // The bars stick out of the cloth's hems.
  for (const [y, z] of [[TOP[1], TOP[2]], [KNEE[1], KNEE[2]]]) {
    for (const s of [-1, 1]) rail(ctx, look([s * CLOTH, y, z]), look([s * (HALF + 0.05), y, z]), colors, px, 0.05);
  }
  sitter?.(look);
}

/** A chair folded flat on the sand with its cloth in loose waves. */
function drawFolded(ctx: Ctx, turn: number, stripes: readonly Stripe[], colors: Colors, px: number, phase: number) {
  ctx.save();
  ctx.scale(1, 0.62);
  ctx.rotate(turn);
  const long = 0.68;
  for (const s of [-1, 1]) bar(ctx, colors.shade, 0.1, [[-long + 0.07, s * HALF + 0.08], [long + 0.07, s * HALF + 0.08]]);
  fillPoly(ctx, colors.shade, [[-long + 0.1, -CLOTH + 0.1], [long, -CLOTH + 0.1], [long, CLOTH + 0.12], [-long + 0.1, CLOTH + 0.12]]);
  for (const s of [-1, 1]) {
    rail(ctx, [-long, s * HALF], [long, s * HALF], colors, px, 0.07);
    rail(ctx, [-long + 0.06, s * (HALF - 0.07)], [long + 0.12, s * (HALF - 0.05)], colors, px, 0.05);
  }
  for (const x of [-long + 0.12, long - 0.05]) rail(ctx, [x, -HALF], [x, HALF], colors, px, 0.05);
  const edge = (s: number, x: number): Dot => [x, s * CLOTH + 0.03 * Math.sin(x * 8 + phase)];
  const along = range(-long + 0.1, long - 0.03, 14);
  path(ctx, [...along.map((x) => edge(-1, x)), ...[...along].reverse().map((x) => edge(1, x))], true);
  ctx.strokeStyle = colors.gap;
  ctx.lineWidth = 0.05;
  ctx.stroke();
  for (const [from, to, color] of stripes) {
    const at = (share: number, x: number): Dot => [x, mix(-CLOTH, CLOTH, share) + 0.03 * Math.sin(x * 8 + phase)];
    fillPoly(ctx, color, [...along.map((x) => at(from, x)), ...[...along].reverse().map((x) => at(Math.min(1, to + px), x))]);
  }
  ctx.fillStyle = withAlpha(colors.ink, 0.22);
  for (const [x, w] of [[-0.36, 0.1], [0.02, 0.13], [0.4, 0.09]]) {
    ctx.beginPath();
    ctx.moveTo(x, -CLOTH);
    ctx.quadraticCurveTo(x + w * 1.3, 0, x + w * 0.2, CLOTH);
    ctx.lineTo(x + w, CLOTH);
    ctx.quadraticCurveTo(x + w * 2.6, 0, x + w * 0.9, -CLOTH);
    ctx.fill();
  }
  ctx.restore();
}

// ── People ──────────────────────────────────────────────────────────────────

const POSES = ['asleep', 'book', 'cone', 'headrest', 'paper', 'drink', 'dog', 'wave'] as const;

function drawSitter(ctx: Ctx, look: Look, rand: Rand, stripes: readonly Stripe[], colors: Colors) {
  const [poseRoll, skinRoll, hairRoll, topRoll, bottomRoll, hatRoll, hatColor, long, crossed, kit, flip] = rolls(rand, 11);
  const pose = pick(POSES, poseRoll);
  const cloth = stripes[0][2];
  const { gap, ink, light } = colors;
  if (pose === 'dog') {
    drawDog(ctx, look, contrastingColor(cloth, [pick(colors.hairs, hairRoll), light, ink], 1.6), pick(colors.brights, topRoll), colors);
    return;
  }
  const skin = pick(colors.skins, skinRoll);
  const hair = contrastingColor(skin, [pick(colors.hairs, hairRoll), ink, light], 1.7);
  const away = withoutColor(colors.brights, cloth);
  const top = contrastingColor(skin, [pick(away, topRoll), light, ink], 1.35);
  const bottom = contrastingColor(skin, [pick(withoutColor(away, top), bottomRoll), top, light], 1.35);
  const hat = contrastingColor(hair, [pick(withoutColor(away, top), hatColor), light, ink], 1.3);
  const s = flip < 0.5 ? -1 : 1;
  /** A place on the body: across, along the cloth, and off it. */
  const on = (w: number, t: number, off: number): Dot => {
    const [, y, z] = clothSpot(w, t, { belly: -0.03, flap: 0, phase: 0 });
    const [z2, y2] = sling(Math.min(1, t + 0.02));
    const [z1, y1] = sling(Math.max(0, t - 0.02));
    const length = Math.hypot(z2 - z1, y2 - y1);
    return look([w, y + ((z2 - z1) / length) * off, z - ((y2 - y1) / length) * off]);
  };
  const at = (w: number, y: number, z: number): Dot => look([w * s, y, z]);

  // Legs: thighs over the front bar, shins down to the sand.
  const knees: Dot[] = [at(-0.12, 0.64, 0.6), at(0.12, 0.64, 0.6)];
  const feet: Dot[] = crossed < 0.45 ? [at(0.06, 0.1, 0.98), at(-0.1, 0.05, 1.0)] : [at(-0.15, 0.04, 0.88), at(0.14, 0.04, 0.96)];
  for (const i of [0, 1]) {
    const [fx, fy] = feet[i];
    disc(ctx, colors.shade, fx + 0.06, fy + 0.02, 0.13, 0.045);
    limb(ctx, skin, gap, 0.1, [on((i ? 0.09 : -0.09) * s, 0.7, 0.08), knees[i], feet[i]]);
    ctx.beginPath();
    ctx.ellipse(fx + 0.02, fy + 0.02, 0.062, 0.05, 0.3, 0, TAU);
    ctx.fillStyle = skin;
    ctx.fill();
  }
  // Shorts or a skirt
  const hem = long < 0.4 ? 0.8 : 0.35;
  for (const i of [0, 1]) {
    const [hx, hy] = on((i ? 0.08 : -0.08) * s, 0.7, 0.08);
    limb(ctx, bottom, gap, 0.15, [[hx, hy], [mix(hx, knees[i][0], hem), mix(hy, knees[i][1], hem)]]);
  }
  // Trunk
  const trunk = [on(-0.17, 0.27, 0.06), on(-0.12, 0.45, 0.08), on(-0.13, 0.68, 0.07), on(0.13, 0.68, 0.07), on(0.12, 0.45, 0.08), on(0.17, 0.27, 0.06)];
  path(ctx, trunk, true);
  ctx.strokeStyle = gap;
  ctx.lineWidth = 0.12;
  ctx.stroke();
  ctx.strokeStyle = top;
  ctx.fillStyle = top;
  ctx.lineWidth = 0.085;
  ctx.stroke();
  ctx.fill();
  if (kit < 0.5) {
    ctx.save();
    path(ctx, trunk, true);
    ctx.clip();
    ctx.strokeStyle = contrastingColor(top, [light, ink], 1.6);
    ctx.lineWidth = 0.028;
    ctx.beginPath();
    for (const t of [0.34, 0.42, 0.5, 0.58]) {
      ctx.moveTo(...on(-0.25, t, 0.08));
      ctx.lineTo(...on(0.25, t, 0.08));
    }
    ctx.stroke();
    ctx.restore();
  }

  const [hx, hy] = on(0, 0.13, 0.13);
  const [nx, ny] = on(0, 0.27, 0.07);
  const R = 0.115;
  const shoulder = (w: number): Dot => on(w * 0.17, 0.3, 0.08);
  const arm = (w: number, elbow: Dot, hand: Dot) => {
    limb(ctx, skin, gap, 0.075, [shoulder(w), elbow, hand]);
    limb(ctx, top, top, 0.05, [shoulder(w), [mix(shoulder(w)[0], elbow[0], 0.4), mix(shoulder(w)[1], elbow[1], 0.4)]]);
  };
  const behind = pose === 'headrest';
  if (behind) for (const w of [-1, 1]) arm(w, [hx + w * 0.33, hy - 0.02], [hx + w * 0.08, hy - 0.06]);

  // Head
  if (long > 0.55) {
    path(ctx, [[hx - R * 1.15, hy], [hx - R * 1.25, hy + 0.2], [hx + R * 1.25, hy + 0.2], [hx + R * 1.15, hy]], true);
    ctx.lineWidth = 0.05;
    ctx.strokeStyle = hair;
    ctx.fillStyle = hair;
    ctx.stroke();
    ctx.fill();
  }
  limb(ctx, skin, skin, 0.08, [[nx, ny], [hx, hy]]);
  disc(ctx, gap, hx, hy, R + 0.024);
  disc(ctx, hair, hx, hy - 0.012, R + 0.008);
  disc(ctx, skin, hx, hy + 0.022, R * 0.86, R * 0.88);
  const eyes = contrastingColor(skin, [ink, light], 2);
  if (pose !== 'asleep') {
    if (hatRoll < 0.6) {
      for (const w of [-1, 1]) {
        ctx.fillStyle = eyes;
        ctx.beginPath();
        ctx.roundRect(hx + w * 0.045 - 0.038, hy - 0.01, 0.076, 0.052, 0.022);
        ctx.fill();
      }
      bar(ctx, eyes, 0.014, [[hx - R * 0.85, hy + 0.004], [hx + R * 0.85, hy + 0.004]]);
    } else {
      for (const w of [-1, 1]) disc(ctx, eyes, hx + w * 0.042, hy + 0.018, 0.013, 0.017);
    }
    ctx.strokeStyle = eyes;
    ctx.lineWidth = 0.013;
    ctx.beginPath();
    ctx.arc(hx, hy + 0.05, 0.036, 0.15 * Math.PI, 0.85 * Math.PI);
    ctx.stroke();
  }
  const sunHat = (x: number, y: number, tilt: number) => {
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(tilt);
    disc(ctx, gap, 0, 0, 0.235, 0.105);
    disc(ctx, hat, 0, 0, 0.215, 0.085);
    ctx.beginPath();
    ctx.moveTo(-0.115, 0.0);
    ctx.bezierCurveTo(-0.115, -0.17, 0.115, -0.17, 0.115, 0.0);
    ctx.quadraticCurveTo(0, 0.045, -0.115, 0.0);
    ctx.fillStyle = hat;
    ctx.fill();
    ctx.strokeStyle = contrastingColor(hat, [top, ink, light], 1.5);
    ctx.lineWidth = 0.03;
    ctx.beginPath();
    ctx.moveTo(-0.112, -0.012);
    ctx.quadraticCurveTo(0, 0.035, 0.112, -0.012);
    ctx.stroke();
    ctx.restore();
  };
  if (pose === 'asleep') {
    // The hat lies on the sleeper's face.
    sunHat(hx + 0.01, hy + 0.045, 0.1 * s);
    arm(-1, [mix(nx, hx, 0) - 0.27, ny + 0.2], [nx - 0.03, ny + 0.26]);
    arm(1, [nx + 0.27, ny + 0.2], [nx + 0.04, ny + 0.23]);
    return;
  }
  if (hatRoll > 0.45) sunHat(hx, hy - 0.06, -0.06 * s);

  const rest = (w: number) => arm(w, [nx + w * 0.28, ny + 0.16], [nx + w * 0.07, ny + 0.28]);
  if (pose === 'book') {
    arm(-1, [nx - 0.25, ny + 0.17], [nx - 0.13, ny + 0.06]);
    arm(1, [nx + 0.25, ny + 0.17], [nx + 0.13, ny + 0.06]);
    const cover = contrastingColor(top, [pick(away, kit), light], 1.3);
    const [bx, by] = [nx, ny + 0.02];
    for (const [color, grow] of [[gap, 0.05], [cover, 0]] as const) {
      ctx.beginPath();
      ctx.moveTo(bx, by - 0.1);
      ctx.lineTo(bx + 0.17, by - 0.15);
      ctx.lineTo(bx + 0.17, by + 0.07);
      ctx.lineTo(bx, by + 0.12);
      ctx.lineTo(bx - 0.17, by + 0.07);
      ctx.lineTo(bx - 0.17, by - 0.15);
      ctx.closePath();
      if (grow) {
        ctx.strokeStyle = color;
        ctx.lineWidth = grow;
        ctx.stroke();
      } else {
        ctx.fillStyle = color;
        ctx.fill();
      }
    }
    bar(ctx, contrastingColor(cover, [light, ink], 1.5), 0.02, [[bx, by - 0.1], [bx, by + 0.12]]);
    disc(ctx, contrastingColor(cover, [light, ink], 1.5), bx + 0.085, by - 0.02, 0.035);
    for (const w of [-1, 1]) disc(ctx, skin, nx + w * 0.17, ny + 0.02, 0.034);
  } else if (pose === 'paper') {
    const sheet = light;
    const [bx, by] = [nx, ny + 0.05];
    const outline = (): void => path(ctx, [[bx, by - 0.16], [bx + 0.27, by - 0.22], [bx + 0.27, by + 0.14], [bx, by + 0.2], [bx - 0.27, by + 0.14], [bx - 0.27, by - 0.22]], true);
    outline();
    ctx.strokeStyle = gap;
    ctx.lineWidth = 0.045;
    ctx.stroke();
    ctx.fillStyle = sheet;
    ctx.fill();
    const print = lerpColor(sheet, contrastingColor(sheet, [ink, light], 3), 0.62);
    for (const w of [-1, 1]) {
      const point = (x: number, y: number): Dot => [bx + w * x, by + y - x * 0.22];
      fillPoly(ctx, w < 0 ? contrastingColor(sheet, [pick(away, kit), ink], 1.4) : print, [point(0.04, -0.1), point(0.15, -0.1), point(0.15, 0.02), point(0.04, 0.02)]);
      for (const y of [-0.09, -0.05, -0.01]) bar(ctx, print, 0.013, [point(0.175, y), point(0.24, y)]);
      for (const y of [0.06, 0.1]) bar(ctx, print, 0.013, [point(0.04, y), point(0.24, y)]);
    }
    bar(ctx, print, 0.012, [[bx, by - 0.16], [bx, by + 0.2]]);
    for (const w of [-1, 1]) disc(ctx, skin, bx + w * 0.27, by - 0.02, 0.036, 0.05);
  } else if (pose === 'cone') {
    rest(-s);
    const hand: Dot = [hx + s * 0.27, hy + 0.12];
    arm(s, [nx + s * 0.32, ny + 0.16], hand);
    const [cx, cy] = [hand[0], hand[1] - 0.09];
    const scoop = contrastingColor(hair, [pick(away, kit), light], 1.2);
    for (const x of [-0.045, 0.045]) disc(ctx, gap, cx + x, cy - 0.05, 0.075);
    disc(ctx, gap, cx, cy - 0.12, 0.078);
    fillPoly(ctx, colors.wood, [[cx - 0.07, cy - 0.02], [cx + 0.07, cy - 0.02], [cx, cy + 0.16]]);
    disc(ctx, scoop, cx - 0.045, cy - 0.05, 0.055);
    disc(ctx, contrastingColor(scoop, [light, ...away], 1.3), cx + 0.045, cy - 0.05, 0.055);
    disc(ctx, scoop, cx, cy - 0.12, 0.058);
    disc(ctx, skin, hand[0], hand[1] + 0.005, 0.04);
  } else if (pose === 'drink') {
    rest(-s);
    const hand: Dot = [nx + s * 0.36, ny + 0.02];
    arm(s, [nx + s * 0.3, ny + 0.2], hand);
    const [cx, cy] = [hand[0], hand[1] - 0.02];
    const juice = contrastingColor(cloth, [pick(away, kit), light], 1.3);
    path(ctx, [[cx - 0.065, cy - 0.16], [cx + 0.065, cy - 0.16], [cx + 0.045, cy + 0.06], [cx - 0.045, cy + 0.06]], true);
    ctx.strokeStyle = gap;
    ctx.lineWidth = 0.04;
    ctx.stroke();
    ctx.fillStyle = juice;
    ctx.fill();
    bar(ctx, contrastingColor(juice, [light, ink], 1.4), 0.02, [[cx - 0.01, cy - 0.1], [cx + 0.03, cy - 0.27], [cx + 0.09, cy - 0.29]]);
    disc(ctx, contrastingColor(juice, [light, ink], 1.4), cx - 0.055, cy - 0.17, 0.045);
    disc(ctx, skin, cx, cy + 0.02, 0.042, 0.036);
  } else if (pose === 'wave') {
    rest(-s);
    arm(s, [nx + s * 0.33, ny - 0.02], [nx + s * 0.36, ny - 0.34]);
    disc(ctx, skin, nx + s * 0.36, ny - 0.37, 0.05);
  } else {
    // The hands are behind the head.
    disc(ctx, hair, hx, hy - 0.06, R * 0.7, R * 0.4);
  }
}

/** A dog has taken the chair and sleeps in the fold. */
function drawDog(ctx: Ctx, look: Look, fur: string, collar: string, colors: Colors) {
  const [x, y] = look([0, 0.42, 0.18]);
  const { gap } = colors;
  const line = contrastingColor(fur, [colors.ink, colors.light], 2);
  const shape = (trace: () => void, color = fur) => {
    ctx.beginPath();
    trace();
    ctx.strokeStyle = gap;
    ctx.lineWidth = 0.04;
    ctx.stroke();
    ctx.fillStyle = color;
    ctx.fill();
  };
  ctx.save();
  ctx.translate(x, y);
  limb(ctx, fur, gap, 0.055, [[0.22, 0.02], [0.4, 0.0], [0.42, -0.16]]);
  shape(() => ctx.ellipse(0.02, 0, 0.3, 0.17, 0.05, 0, TAU));
  shape(() => ctx.ellipse(0.17, 0.05, 0.12, 0.12, 0, 0, TAU));
  limb(ctx, fur, gap, 0.07, [[-0.1, 0.12], [-0.24, 0.2], [-0.32, 0.2]]);
  shape(() => {
    ctx.moveTo(-0.1, -0.18);
    ctx.bezierCurveTo(-0.28, -0.26, -0.36, -0.1, -0.44, 0.0);
    ctx.bezierCurveTo(-0.5, 0.08, -0.42, 0.14, -0.32, 0.12);
    ctx.bezierCurveTo(-0.16, 0.12, -0.04, 0.06, -0.1, -0.18);
  });
  disc(ctx, line, -0.445, 0.035, 0.03, 0.024);
  ctx.strokeStyle = line;
  ctx.lineWidth = 0.016;
  ctx.beginPath();
  ctx.arc(-0.3, -0.03, 0.03, 0.1 * Math.PI, 0.9 * Math.PI);
  ctx.stroke();
  shape(() => {
    ctx.moveTo(-0.16, -0.17);
    ctx.bezierCurveTo(-0.04, -0.2, 0.0, 0.02, -0.08, 0.1);
    ctx.bezierCurveTo(-0.17, 0.12, -0.2, -0.06, -0.16, -0.17);
  }, lerpColor(fur, line, 0.3));
  bar(ctx, collar, 0.035, [[-0.02, -0.12], [0.02, 0.1]]);
  ctx.restore();
}

// ── Parasols and beach things ───────────────────────────────────────────────

function drawParasol(ctx: Ctx, rand: Rand, stripeMix: number, colors: Colors, px: number) {
  const [a, b, lean, gores, fringe, phase, c] = rolls(rand, 7);
  const first = pick(colors.brights, a);
  const others = withoutColor(colors.brights, first).filter((color) => contrastRatio(color, first) >= 1.4);
  const second = b < stripeMix * 0.45 && others.length > 0 ? pick(others, c) : contrastingColor(first, [colors.light, colors.ink], 1.5);
  const count = 6 + 2 * Math.floor(gores * 2);
  const tilt = (lean - 0.5) * 0.36;
  const r = 0.74;
  const top = 1.32;
  // Shade on the sand
  disc(ctx, colors.shade, 0.72, -0.18, 0.66, 0.26, -0.1);
  bar(ctx, colors.shade, 0.05, [[0, 0], [0.7, -0.18]]);
  disc(ctx, colors.ridge, 0, 0.0, 0.12, 0.05);
  ctx.save();
  ctx.rotate(tilt);
  rail(ctx, [0, 0], [0, -top], colors, px, 0.05);
  ctx.translate(0, -top);
  const flat = 0.3;
  const rim = (angle: number): Dot => [Math.cos(angle) * r, Math.sin(angle) * r * flat];
  // Underside behind the pole
  ctx.beginPath();
  ctx.ellipse(0, 0, r, r * flat, 0, 0, TAU);
  ctx.strokeStyle = colors.gap;
  ctx.lineWidth = 0.06;
  ctx.stroke();
  const apex: Dot = [0, -r * 0.56];
  const rib = (angle: number, back: boolean) => {
    const [x, y] = rim(angle);
    const control: Dot = [x * 0.82, apex[1] + (y - apex[1]) * 0.3 - 0.06];
    if (back) ctx.quadraticCurveTo(...control, ...apex);
    else ctx.quadraticCurveTo(...control, x, y);
  };
  ctx.beginPath();
  ctx.moveTo(...apex);
  rib(Math.PI, false);
  ctx.lineTo(...rim(0));
  rib(0, true);
  ctx.stroke();
  const skew = (phase - 0.5) * 0.3;
  const at = (i: number) => Math.PI * (1 - Math.max(0, Math.min(1, (i + skew) / count)));
  for (let i = 0; i <= count; i++) {
    const [from, to] = [at(i), at(i + 1)];
    if (from === to) continue;
    ctx.fillStyle = i % 2 ? second : first;
    ctx.beginPath();
    ctx.moveTo(...apex);
    rib(from, false);
    for (const k of [0.25, 0.5, 0.75, 1]) ctx.lineTo(...rim(mix(from, to, k)));
    rib(to, true);
    ctx.fill();
    // The valance flutters.
    const [x0, y0] = rim(from);
    const [x1, y1] = rim(to);
    const drop = 0.12 + 0.05 * Math.sin(i * 1.7 + phase * TAU);
    const drift = 0.05 + 0.03 * Math.sin(i * 2.3 + fringe * TAU);
    ctx.fillStyle = lerpColor(i % 2 ? second : first, colors.ink, 0.16);
    ctx.beginPath();
    ctx.moveTo(x0, y0 - 0.005);
    ctx.quadraticCurveTo((x0 + x1) / 2, (y0 + y1) / 2 + 0.03, x1, y1 - 0.005);
    ctx.bezierCurveTo(x1 + drift * 0.6, y1 + drop, x0 + drift, y0 + drop, x0, y0 - 0.005);
    ctx.fill();
  }
  // Shaded side
  ctx.beginPath();
  ctx.moveTo(...apex);
  rib(Math.PI, false);
  for (const k of [0.1, 0.2, 0.3]) ctx.lineTo(...rim(Math.PI * (1 - k)));
  rib(Math.PI * 0.7, true);
  ctx.fillStyle = withAlpha(colors.ink, 0.16);
  ctx.fill();
  disc(ctx, colors.woodDark, 0, apex[1] - 0.03, 0.035, 0.05);
  ctx.restore();
}

const THINGS = ['ball', 'bucket', 'sandals', 'bag', 'gull', 'shells', 'hat', 'crab'] as const;

/** Small things around the chairs, about 0.4 metres wide, standing at (0, 0). */
function drawThing(ctx: Ctx, rand: Rand, colors: Colors) {
  const [kindRoll, a, b, flip, turn] = rolls(rand, 5);
  const kind = pick(THINGS, kindRoll);
  const { gap, ink, light, shade } = colors;
  const main = pick(colors.brights, a);
  const other = contrastingColor(main, [pick(withoutColor(colors.brights, main), b), light, ink], 1.5);
  const outlined = (color: string, trace: () => void) => {
    ctx.beginPath();
    trace();
    ctx.strokeStyle = gap;
    ctx.lineWidth = 0.04;
    ctx.stroke();
    ctx.fillStyle = color;
    ctx.fill();
  };
  if (kind === 'ball') {
    disc(ctx, shade, 0.12, 0, 0.18, 0.07);
    const r = 0.17;
    ctx.translate(0, -r * 0.9);
    ctx.rotate((turn - 0.5) * 2);
    outlined(contrastingColor(main, [light, ink], 1.5), () => ctx.arc(0, 0, r, 0, TAU));
    [main, other, main].forEach((color, i) => {
      const from = (i / 3) * TAU;
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.moveTo(-0.03, -0.04);
      ctx.quadraticCurveTo(Math.cos(from - 0.4) * r * 0.6, Math.sin(from - 0.4) * r * 0.6, Math.cos(from) * r, Math.sin(from) * r);
      ctx.arc(0, 0, r, from, from + TAU / 6);
      ctx.quadraticCurveTo(Math.cos(from + 0.65) * r * 0.6, Math.sin(from + 0.65) * r * 0.6, -0.03, -0.04);
      ctx.fill();
    });
  } else if (kind === 'bucket') {
    disc(ctx, shade, 0.1, 0, 0.18, 0.06);
    limb(ctx, other, gap, 0.035, [[0.26, 0.02], [0.18, -0.34]]);
    outlined(other, () => ctx.roundRect(0.12, -0.44, 0.11, 0.13, 0.04));
    outlined(main, () => {
      ctx.moveTo(-0.17, -0.26);
      ctx.lineTo(0.13, -0.26);
      ctx.lineTo(0.09, 0.0);
      ctx.quadraticCurveTo(-0.02, 0.04, -0.13, 0.0);
      ctx.closePath();
    });
    disc(ctx, lerpColor(main, ink, 0.3), -0.02, -0.26, 0.15, 0.04);
    ctx.strokeStyle = other;
    ctx.lineWidth = 0.022;
    ctx.beginPath();
    ctx.arc(-0.02, -0.25, 0.15, Math.PI * 1.08, Math.PI * 1.92);
    ctx.moveTo(-0.15, -0.14);
    ctx.quadraticCurveTo(-0.02, -0.1, 0.11, -0.14);
    ctx.stroke();
  } else if (kind === 'sandals') {
    ctx.scale(1, 0.75);
    ctx.rotate((turn - 0.5) * 2.4);
    for (const s of [-1, 1]) {
      ctx.save();
      ctx.translate(s * 0.09, s * 0.03);
      ctx.rotate(s * 0.16);
      disc(ctx, shade, 0.03, 0.03, 0.065, 0.15);
      outlined(main, () => ctx.ellipse(0, 0, 0.062, 0.15, 0, 0, TAU));
      ctx.strokeStyle = other;
      ctx.lineWidth = 0.026;
      ctx.beginPath();
      ctx.moveTo(-0.05, 0.02);
      ctx.quadraticCurveTo(-0.02, -0.06, 0, -0.08);
      ctx.quadraticCurveTo(0.02, -0.06, 0.05, 0.02);
      ctx.stroke();
      ctx.restore();
    }
  } else if (kind === 'bag') {
    disc(ctx, shade, 0.12, 0, 0.26, 0.07);
    ctx.strokeStyle = other;
    ctx.lineWidth = 0.03;
    ctx.beginPath();
    ctx.ellipse(0, -0.27, 0.12, 0.17, 0, Math.PI, 0);
    ctx.stroke();
    outlined(main, () => {
      ctx.moveTo(-0.24, -0.3);
      ctx.quadraticCurveTo(0, -0.24, 0.24, -0.3);
      ctx.lineTo(0.19, -0.01);
      ctx.quadraticCurveTo(0, 0.03, -0.19, -0.01);
      ctx.closePath();
    });
    ctx.fillStyle = other;
    for (const x of [-0.12, 0, 0.12]) fillPoly(ctx, other, [[x - 0.028, -0.26], [x + 0.028, -0.26], [x * 0.85 + 0.024, 0], [x * 0.85 - 0.024, 0]]);
  } else if (kind === 'gull') {
    ctx.scale(flip < 0.5 ? -1 : 1, 1);
    const body = contrastingColor(colors.sand, [light, ink], 1.12);
    const wing = lerpColor(body, contrastingColor(body, [ink, light], 2), 0.45);
    const beak = nearestHue(colors.brights, 40);
    disc(ctx, shade, 0.12, 0, 0.2, 0.05);
    bar(ctx, beak, 0.022, [[-0.02, 0], [-0.02, -0.14]]);
    bar(ctx, beak, 0.022, [[0.05, 0.01], [0.04, -0.14]]);
    outlined(body, () => {
      ctx.moveTo(0.2, -0.42);
      ctx.bezierCurveTo(0.08, -0.48, 0.07, -0.34, 0.02, -0.28);
      ctx.bezierCurveTo(-0.08, -0.26, -0.2, -0.22, -0.32, -0.12);
      ctx.bezierCurveTo(-0.16, -0.06, 0.1, -0.05, 0.17, -0.2);
      ctx.bezierCurveTo(0.2, -0.28, 0.22, -0.34, 0.2, -0.42);
    });
    ctx.fillStyle = wing;
    ctx.beginPath();
    ctx.moveTo(0.06, -0.24);
    ctx.bezierCurveTo(-0.06, -0.28, -0.24, -0.2, -0.36, -0.11);
    ctx.bezierCurveTo(-0.2, -0.1, 0.02, -0.1, 0.06, -0.24);
    ctx.fill();
    fillPoly(ctx, beak, [[0.2, -0.42], [0.31, -0.375], [0.2, -0.36]]);
    disc(ctx, contrastingColor(body, [ink, light], 2), 0.16, -0.4, 0.014);
  } else if (kind === 'hat') {
    disc(ctx, shade, 0.05, 0.02, 0.26, 0.1);
    outlined(main, () => ctx.ellipse(0, -0.02, 0.25, 0.1, 0, 0, TAU));
    ctx.fillStyle = main;
    ctx.beginPath();
    ctx.moveTo(-0.13, -0.03);
    ctx.bezierCurveTo(-0.13, -0.24, 0.13, -0.24, 0.13, -0.03);
    ctx.quadraticCurveTo(0, 0.03, -0.13, -0.03);
    ctx.fill();
    ctx.strokeStyle = other;
    ctx.lineWidth = 0.035;
    ctx.beginPath();
    ctx.moveTo(-0.128, -0.05);
    ctx.quadraticCurveTo(0, 0.01, 0.128, -0.05);
    ctx.stroke();
  } else if (kind === 'crab') {
    const shell = nearestHue(colors.brights, 10);
    disc(ctx, shade, 0.04, 0, 0.19, 0.06);
    ctx.strokeStyle = shell;
    ctx.lineWidth = 0.028;
    ctx.beginPath();
    for (const s of [-1, 1]) {
      for (const k of [0, 1, 2]) {
        ctx.moveTo(s * 0.09, -0.07);
        ctx.lineTo(s * (0.2 - k * 0.02), -0.1 + k * 0.05);
        ctx.lineTo(s * (0.23 - k * 0.03), -0.02 + k * 0.03);
      }
      ctx.moveTo(s * 0.1, -0.12);
      ctx.lineTo(s * 0.19, -0.2);
    }
    ctx.stroke();
    for (const s of [-1, 1]) {
      ctx.fillStyle = shell;
      ctx.beginPath();
      ctx.moveTo(s * 0.19, -0.23);
      ctx.arc(s * 0.19, -0.23, 0.06, -Math.PI / 2 + 0.4 * s, -Math.PI / 2 + 0.4 * s + TAU - 0.9);
      ctx.fill();
    }
    outlined(shell, () => ctx.ellipse(0, -0.09, 0.14, 0.09, 0, 0, TAU));
    const eye = contrastingColor(shell, [light, ink], 2);
    for (const s of [-1, 1]) disc(ctx, eye, s * 0.045, -0.12, 0.018);
  } else {
    ctx.rotate(turn * TAU);
    const tone = contrastingColor(colors.sand, [main, other], 1.4);
    ctx.beginPath();
    for (let i = 0; i < 10; i++) {
      const r = i % 2 ? 0.05 : 0.14;
      ctx.lineTo(Math.cos((i / 10) * TAU) * r, Math.sin((i / 10) * TAU) * r * 0.8);
    }
    ctx.closePath();
    ctx.strokeStyle = tone;
    ctx.lineWidth = 0.05;
    ctx.stroke();
    ctx.fillStyle = tone;
    ctx.fill();
    for (const [x, y] of [[0.24, 0.05], [0.2, -0.12]]) disc(ctx, lerpColor(colors.sand, light, 0.8), x, y, 0.04, 0.03);
  }
}

// scheme-mode: semantic — sand is a tint of bg, canvases, clothes and toys use all fgColors
export const deckchairCanvasRows: PatternGenerator = {
  name: 'deckchair-canvas-rows',
  displayName: 'Deckchair Canvas Rows',
  description:
    'Rows of wooden deckchairs with striped canvas, no two alike, sag and billow in the sea breeze between parasols, sleepers with hats, readers, ice cream, gulls and beach toys. Summer holiday, seaside, beach chairs.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const chairSize = getParam(options, paramDefs, 'chairSize');
    const stripeMix = getParam(options, paramDefs, 'stripeMix');
    const sunbathers = getParam(options, paramDefs, 'sunbathers');
    const granularity = getParam(options, paramDefs, 'granularity');

    const place = forkPlaces(rand);
    const byLight = [bg, ...fgColors].sort((a, b) => contrastRatio(b, '#000000') - contrastRatio(a, '#000000'));
    const light = byLight[0];
    const ink = byLight[byLight.length - 1];
    const dark = contrastRatio(bg, '#000000') < 4.5;
    const warm = nearestHue(fgColors, 42);
    const { h, s } = rgbToHsl(...hexToRgb(warm));
    const honey = h > 18 && h < 60 && s > 25;
    const sand = dark ? lerpColor(lerpColor(bg, light, 0.07), warm, 0.1) : lerpColor(bg, warm, honey ? 0.34 : 0.15);
    const visible = fgColors.filter((color) => contrastRatio(color, sand) >= 1.45);
    const brights = visible.length > 0 ? visible : fgColors;
    const wood = contrastingColor(sand, [honey ? lerpColor(warm, light, dark ? 0.35 : 0.5) : lerpColor(fgColors[0], light, 0.4), light, ink], dark ? 2.4 : 1.05);
    const colors: Colors = {
      gap: lerpColor(sand, bg, 0.45),
      sand,
      ridge: lerpColor(sand, dark ? light : warm, dark ? 0.09 : 0.3),
      shade: lerpColor(sand, ink, dark ? 0.55 : 0.24),
      wood,
      woodDark: lerpColor(wood, ink, 0.42),
      light,
      ink,
      brights,
      skins: hasWarmth(fgColors)
        ? ['#f0c39c', '#d99a6c', '#a9683f', '#7a4527']
        : [lerpColor(light, brights[0], 0.18), lerpColor(light, ink, 0.45), lerpColor(light, brights[0], 0.4)],
      hairs: hasWarmth(fgColors) ? [ink, lerpColor('#5b341f', ink, 0.3), lerpColor(warm, light, 0.15), lerpColor(nearestHue(fgColors, 14), ink, 0.3)] : [ink, lerpColor(ink, light, 0.3), light],
    };

    const unit = (Math.min(width, height) / granularity) * METRE * chairSize;
    const reachX = width / 2 / unit;
    const reachY = height / 2 / unit;
    const px = 1 / unit;
    ctx.fillStyle = sand;
    ctx.fillRect(0, 0, width, height);
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    // Wind ripples in the sand
    const shift = place(0)();
    const drift = place(1)() * TAU;
    ctx.strokeStyle = colors.ridge;
    ctx.lineWidth = Math.max(0.035, px * 1.2);
    for (let line = Math.floor(-reachY / 0.27) - 1; line * 0.27 < reachY + 0.3; line++) {
      const own = place(2, line);
      const [phase, start] = [own() * TAU, own()];
      const step = 1.7;
      for (let k = Math.floor(-reachX / step) - 1; k * step < reachX + step; k++) {
        const from = (k + start) * step;
        const long = step * (0.45 + 0.35 * place(3, line, k)());
        ctx.beginPath();
        for (let i = 0; i <= 8; i++) {
          const x = from + (i / 8) * long;
          ctx.lineTo(x, line * 0.27 + 0.06 * Math.sin(x * 2.1 + drift) + 0.025 * Math.sin(x * 5 + phase));
        }
        ctx.stroke();
      }
    }

    const firstRow = Math.floor((-reachY - 0.6) / ROW) - 1;
    for (let row = firstRow; (row - 0.5) * ROW < reachY + 1.6; row++) {
      const own = place(4, row);
      const [offset, lean] = rolls(own, 2);
      const facing = (row & 1 ? 1 : -1) * (0.42 + lean * 0.24);
      const line = (row + shift) * ROW;
      const spots: { x: number; y: number; draw: () => void }[] = [];
      for (let col = Math.floor((-reachX - 1.4) / COL) - 1; (col - 1) * COL < reachX + 1.4; col++) {
        const slot = place(5, col, row);
        const [kind, jx, jy, turn, occupied, belly, phase, thing, thingX, tipRoll, second] = rolls(slot, 11);
        const x = (col + offset + (jx - 0.5) * 0.16) * COL;
        const y = line + (jy - 0.5) * 0.14;
        const streams = [forkRand(slot), forkRand(slot), forkRand(slot), forkRand(slot)];
        if (x < -reachX - 1.5 || x > reachX + 1.5 || y > reachY + 1.6 || y < -reachY - 0.9) continue;
        const stripes = weave(streams[0], stripeMix, colors);
        const yaw = facing + (turn - 0.5) * 0.36;
        const wind: Wind = { belly: 0.05 + belly * 0.15, flap: phase < 0.7 ? 0.22 + belly * 0.22 : 0, phase: phase * TAU };
        const at = (dx: number, dy: number, draw: () => void) =>
          spots.push({
            x: x + dx,
            y: y + dy,
            draw: () => {
              ctx.save();
              ctx.translate(x + dx, y + dy);
              draw();
              ctx.restore();
            },
          });
        if (kind < 0.17) {
          at(0, 0, () => drawParasol(ctx, streams[1], stripeMix, colors, px));
          at(-0.3, 0.22, () => drawThing(ctx, streams[2], colors));
          at(0.34, 0.2, () => drawThing(ctx, streams[3], colors));
          continue;
        }
        if (kind < 0.24) {
          at(0, -0.2, () => drawFolded(ctx, (turn - 0.5) * 1.2, stripes, colors, px, phase * TAU));
        } else if (kind < 0.31) {
          // Blown over onto its side
          const lying = tipRoll < 0.5 ? -1 : 1;
          const tip = ([w, up, z]: Spot): Spot => [lying * (up - 0.55), HALF + lying * w, z];
          at(0, 0, () => drawChair(ctx, yaw * 0.7, tip, stripes, { ...wind, flap: 0 }, colors, px));
        } else {
          const sits = occupied < sunbathers;
          at(0, 0, () =>
            drawChair(ctx, yaw, undefined, stripes, sits ? { belly: -0.03, flap: 0, phase: 0 } : wind, colors, px, sits ? (look) => drawSitter(ctx, look, streams[1], stripes, colors) : undefined),
          );
        }
        if (thing < 0.62 && px < 0.045) at((thingX < 0.5 ? -0.66 : 0.66) + (second - 0.5) * 0.1, 0.32 + second * 0.14, () => drawThing(ctx, streams[2], colors));
      }
      spots.sort((a, b) => a.y - b.y).forEach((spot) => spot.draw());
    }
    ctx.restore();
  },
};
