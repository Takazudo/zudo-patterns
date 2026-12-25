import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getParam, getStaticParamKeys, hexToRgb, lerpColor, randomizeDefaults, rgbToHsl, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, enterVisibleFrame, forkPlaces, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'clockSize', label: 'Clock Size', min: 0.8, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'windborne', label: 'Blown Away', min: 0.2, max: 1, step: 0.05, defaultValue: 0.6 },
  { type: 'slider', key: 'travellers', label: 'Travellers', min: 0.2, max: 1, step: 0.05, defaultValue: 0.75 },
  granularityParam({ min: 0.75 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const clamp = (value: number, low = 0, high = 1) => Math.max(low, Math.min(high, value));
const mod = (value: number, by: number) => ((value % by) + by) % by;
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const lightness = (color: string) => contrastRatio(color, '#000000');

/**
 * The palette colour nearest to a hue. A palette of greys has no hues, so it gives tones instead:
 * rank 0 stands out most from the ground, rank 1 least.
 */
function paintBox(brights: readonly string[], ground: string) {
  const grey = brights.length > 1 && brights.every((color) => rgbToHsl(...hexToRgb(color)).s < 12);
  const ranked = [...brights].sort((a, b) => contrastRatio(b, ground) - contrastRatio(a, ground));
  return (hue: number, rank: number) => (grey ? ranked[Math.round(rank * (ranked.length - 1))] : nearestHue(brights, hue));
}

/** Add a smooth line through the points to the current path. */
function through(ctx: Ctx, points: readonly Dot[], closed = false) {
  const n = points.length;
  const at = (i: number) => (closed ? points[(i + n) % n] : points[clamp(i, 0, n - 1)]);
  ctx.moveTo(...points[0]);
  for (let i = 0; i < (closed ? n : n - 1); i++) {
    const [a, b, c, d] = [at(i - 1), at(i), at(i + 1), at(i + 2)];
    ctx.bezierCurveTo(b[0] + (c[0] - a[0]) / 6, b[1] + (c[1] - a[1]) / 6, c[0] - (d[0] - b[0]) / 6, c[1] - (d[1] - b[1]) / 6, c[0], c[1]);
  }
  if (closed) ctx.closePath();
}

/** Draws things about their own origin, with a dark rim that never gets thinner than a pixel. */
class Pen {
  constructor(
    readonly ctx: Ctx,
    readonly ink: string,
    /** Pixels per unit of the thing */
    readonly pixel: number,
    readonly rim = 0.012,
  ) {}
  at(x: number, y: number, size: number, draw: (pen: Pen) => void, turn = 0, mirror = false, rim = this.rim) {
    const { ctx } = this;
    ctx.save();
    ctx.translate(x, y);
    if (turn) ctx.rotate(turn);
    ctx.scale(mirror ? -size : size, size);
    draw(new Pen(ctx, this.ink, this.pixel * size, rim));
    ctx.restore();
  }
  form(color: string, trace: (ctx: Ctx) => void, rim = this.rim) {
    const { ctx } = this;
    ctx.beginPath();
    trace(ctx);
    if (rim > 0) {
      ctx.lineJoin = 'round';
      ctx.lineWidth = 2 * Math.max(rim, 0.6 / this.pixel);
      ctx.strokeStyle = lerpColor(color, this.ink, 0.76);
      ctx.stroke();
    }
    ctx.fillStyle = color;
    ctx.fill();
  }
  blob(color: string, points: readonly Dot[], rim?: number) {
    this.form(color, (ctx) => through(ctx, points, true), rim);
  }
  poly(color: string, points: readonly Dot[], rim?: number) {
    this.form(
      color,
      (ctx) => {
        for (const point of points) ctx.lineTo(...point);
        ctx.closePath();
      },
      rim,
    );
  }
  box(color: string, x: number, y: number, w: number, h: number, r: number | number[] = 0, rim?: number) {
    this.form(color, (ctx) => ctx.roundRect(x, y, w, h, r), rim);
  }
  ball(color: string, x: number, y: number, rx: number, ry = rx, turn = 0, rim?: number) {
    this.form(color, (ctx) => ctx.ellipse(x, y, rx, ry, turn, 0, TAU), rim);
  }
  disc(color: string, x: number, y: number, rx: number, ry = rx, turn = 0) {
    this.ball(color, x, y, rx, ry, turn, 0);
  }
  line(color: string, width: number, ...points: Dot[]) {
    const { ctx } = this;
    ctx.strokeStyle = color;
    ctx.lineWidth = Math.max(width, 0.8 / this.pixel);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    through(ctx, points);
    ctx.stroke();
  }
  /** A round line with a dark rim */
  limb(color: string, width: number, ...points: Dot[]) {
    this.line(lerpColor(color, this.ink, 0.76), width + 2 * Math.max(this.rim, 0.6 / this.pixel), ...points);
    this.line(color, width, ...points);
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

interface Look {
  ink: string;
  pale: string;
  sky: string;
  meadow: string;
  gold: string;
  red: string;
  green: string;
  seed: string;
  brights: string[];
  skins: string[];
}

// ── Seeds and clocks ────────────────────────────────────────────────────────

/** A flying seed: parachute round (0, -0.5), stalk, and the grain at the lower end. A seat replaces the last part of the stalk. */
function drawSeed(pen: Pen, look: Look, spin: number, seat: boolean) {
  const { ctx } = pen;
  const fine = pen.pixel > 34;
  const rays = fine ? 19 : 9;
  const thread = Math.max(0.011, 0.75 / pen.pixel);
  const under = lerpColor(look.sky, look.ink, 0.34);
  const rayTo = (i: number): Dot => {
    const u = (i / (rays - 1)) * 2 - 1;
    const angle = -Math.PI / 2 + u * 1.42;
    const long = 0.47 * (1 - 0.1 * u * u) * (0.93 + 0.07 * Math.sin(i * 2.4 + spin * 9));
    return [Math.cos(angle) * long * 1.08, -0.42 + Math.sin(angle) * long * 0.74];
  };
  // A dish of light, so that the parachute reads as one shape
  ctx.fillStyle = withAlpha(look.pale, 0.24);
  ctx.beginPath();
  ctx.moveTo(0, -0.42);
  for (let i = 0; i < rays; i++) ctx.lineTo(...rayTo(i));
  ctx.closePath();
  ctx.fill();
  const stalkEnd = seat ? -0.06 : 0.3;
  pen.line(under, thread * 2.6 + 0.012, [0, -0.42], [0.012, -0.2], [0, stalkEnd]);
  ctx.beginPath();
  for (let i = 0; i < rays; i++) {
    const [x, y] = rayTo(i);
    ctx.moveTo(0, -0.42);
    ctx.quadraticCurveTo(x * 0.5, mix(-0.42, y, 0.42), x, y);
    if (!fine) continue;
    const [dx, dy] = [x, y + 0.42];
    for (const side of [-1, 1]) {
      ctx.moveTo(x * 0.72, -0.42 + dy * 0.7);
      ctx.lineTo(x * 0.72 + (dx * 0.6 - dy * side) * 0.13, -0.42 + dy * 0.7 + (dy * 0.6 + dx * side) * 0.13);
      ctx.moveTo(x, y);
      ctx.lineTo(x + (dx * 0.6 - dy * side) * 0.11, y + (dy * 0.6 + dx * side) * 0.11);
    }
  }
  ctx.lineCap = 'round';
  ctx.lineWidth = thread;
  ctx.strokeStyle = look.pale;
  ctx.stroke();
  pen.line(look.pale, thread * 1.7, [0, -0.42], [0.012, -0.2], [0, stalkEnd]);
  pen.disc(look.pale, 0, -0.42, 0.026);
  const y = seat ? 0.5 : 0.3;
  pen.blob(look.seed, [[0, y], [0.044, y + 0.07], [0.034, y + 0.17], [0, y + 0.27], [-0.034, y + 0.17], [-0.044, y + 0.07]], 0.016);
  if (fine) pen.line(lerpColor(look.seed, look.pale, 0.5), 0.012, [-0.014, y + 0.05], [-0.012, y + 0.18]);
}

/** A ball of fine stars. The wind comes from the left and has already emptied `gone` of it. One unit from the middle to the edge. */
function drawClock(pen: Pen, look: Look, gone: number, rand: Rand) {
  const { ctx } = pen;
  const [spin, edge] = rolls(rand, 2);
  const fine = pen.pixel > 40;
  const count = fine ? 120 : 54;
  const rays = fine ? 11 : 7;
  interface Star {
    x: number;
    y: number;
    z: number;
  }
  const stars: Star[] = [];
  for (let i = 0; i < count; i++) {
    const y = 1 - ((i + 0.5) / count) * 2;
    const r = Math.sqrt(1 - y * y);
    const a = i * 2.39996 + spin * TAU;
    const star = { x: Math.cos(a) * r, y, z: Math.sin(a) * r };
    // The wind bites from the upper windward side.
    const bite = star.x * 0.9 + star.y * 0.35 + 0.1 * Math.sin(i * 1.7 + edge * 9);
    if (bite < -1.02 + gone * 1.5) continue;
    if (star.y > 0.9) continue;
    stars.push(star);
  }
  const reach = 0.76;
  // From the far side of the ball to the near one, brighter and sharper
  for (const [from, to, tone, width] of [[-1.01, -0.35, 0.34, 0.013], [-0.35, 0.1, 0.56, 0.015], [0.1, 0.55, 0.8, 0.018], [0.55, 1.01, 1, 0.021]]) {
    const layer = stars.filter(({ z }) => z >= from && z < to);
    if (layer.length === 0) continue;
    const color = lerpColor(look.sky, look.pale, tone);
    ctx.beginPath();
    for (const { x, y } of layer) {
      ctx.moveTo(x * 0.2, y * 0.2);
      ctx.lineTo(x * reach, y * reach);
    }
    ctx.lineCap = 'round';
    ctx.lineWidth = Math.max(width * 0.7, 0.45 / pen.pixel);
    ctx.strokeStyle = lerpColor(color, look.seed, 0.3);
    ctx.stroke();
    ctx.beginPath();
    for (const { x, y, z } of layer) {
      const out = Math.atan2(y, x);
      const flat = 0.36 + 0.64 * Math.abs(z);
      const [cos, sin] = [Math.cos(out), Math.sin(out)];
      for (let k = 0; k < rays; k++) {
        const a = (k / rays) * TAU + x * 5;
        const [u, v] = [Math.cos(a) * 0.235 * flat + 0.05 * (1 - Math.abs(z)), Math.sin(a) * 0.235];
        ctx.moveTo(x * reach, y * reach);
        ctx.lineTo(x * reach + u * cos - v * sin, y * reach + u * sin + v * cos);
      }
    }
    ctx.lineWidth = Math.max(width, 0.55 / pen.pixel);
    ctx.strokeStyle = color;
    ctx.stroke();
    if (tone > 0.5) {
      ctx.beginPath();
      for (const { x, y } of layer) {
        ctx.moveTo(x * reach + 0.026, y * reach);
        ctx.arc(x * reach, y * reach, 0.026, 0, TAU);
      }
      ctx.fillStyle = color;
      ctx.fill();
    }
  }
  // The bare cushion with its pits, and the grains that still sit in it
  const cushion = lerpColor(look.seed, look.pale, 0.42);
  for (const k of [-0.62, -0.25, 0.25, 0.62]) pen.blob(look.green, [[k * 0.16, 0.14], [k * 0.5, 0.2], [k * 0.72, 0.42], [k * 0.34, 0.26]], 0.014);
  pen.ball(cushion, 0, 0, 0.185, 0.17, 0, 0.018);
  for (let i = 0; i < 16; i++) {
    const [a, r] = [i * 2.4, Math.sqrt((i + 0.5) / 16) * 0.15];
    pen.disc(lerpColor(cushion, look.ink, 0.55), Math.cos(a) * r, Math.sin(a) * r * 0.9, 0.013);
  }
}

// ── Travellers ──────────────────────────────────────────────────────────────

interface Outfit {
  coat: string;
  trousers: string;
  hat: string;
  extra: string;
  skin: string;
  hair: string;
}

const drawSuitcase = (pen: Pen, look: Look, color: string, x: number, y: number, size = 1) =>
  pen.at(x, y, size, (p) => {
    p.line(lerpColor(color, look.ink, 0.6), 0.03, [-0.045, 0.01], [-0.03, -0.045], [0.03, -0.045], [0.045, 0.01]);
    p.box(color, -0.125, 0, 0.25, 0.17, 0.02);
    for (const side of [-1, 1]) p.box(lerpColor(color, look.ink, 0.4), side * 0.07 - 0.014, 0, 0.028, 0.17, 0, 0);
    p.disc(look.pale, 0, 0.1, 0.035);
  });

/** Sits on a seat at y = 0.42 and looks to the right */
function drawPerson(pen: Pen, look: Look, wear: Outfit, x: number, small: boolean, wave: boolean) {
  pen.at(x, 0.42, small ? 0.76 : 1, (p) => {
    const { coat, trousers, hat, extra, skin, hair } = wear;
    const shoe = contrastingColor(look.sky, [extra, look.ink, look.pale], 1.4);
    for (const [dx, tone] of [[-0.03, 0.2], [0.02, 0]]) {
      p.limb(lerpColor(trousers, look.ink, tone), 0.07, [dx, -0.035], [dx + 0.13, -0.03], [dx + 0.15, 0.13]);
      p.blob(shoe, [[dx + 0.11, 0.13], [dx + 0.18, 0.12], [dx + 0.25, 0.17], [dx + 0.11, 0.19]], 0.012);
    }
    p.blob(coat, [[-0.1, 0], [-0.105, -0.16], [-0.06, -0.27], [0.05, -0.27], [0.09, -0.14], [0.1, 0]]);
    p.disc(lerpColor(coat, look.pale, 0.6), 0.035, -0.17, 0.012);
    p.disc(lerpColor(coat, look.pale, 0.6), 0.04, -0.1, 0.012);
    // Scarf in the wind
    p.blob(extra, [[-0.05, -0.27], [0.06, -0.26], [0.2, -0.31], [0.34, -0.27], [0.36, -0.21], [0.2, -0.24], [0.06, -0.2], [-0.06, -0.22]], 0.012);
    p.ball(hair, -0.015, -0.365, 0.1, 0.105);
    p.ball(skin, 0.022, -0.355, 0.083, 0.086);
    p.disc(look.ink, 0.055, -0.365, 0.013);
    p.line(lerpColor(skin, look.ink, 0.6), 0.011, [0.042, -0.32], [0.066, -0.312], [0.084, -0.325]);
    p.disc(lerpColor(skin, look.red, 0.45), 0.02, -0.328, 0.017);
    if (small) p.blob(hat, [[-0.1, -0.4], [-0.06, -0.49], [0.02, -0.53], [0.1, -0.46], [0.11, -0.4], [0, -0.42]]);
    else {
      p.box(hat, -0.075, -0.52, 0.16, 0.11, [0.05, 0.05, 0, 0]);
      p.box(hat, -0.13, -0.425, 0.27, 0.03, 0.015);
      p.line(extra, 0.022, [-0.07, -0.436], [0.08, -0.436]);
    }
    const hand: Dot = wave ? [0.24, -0.33] : [0.1, -0.36];
    p.limb(coat, 0.058, [-0.01, -0.21], wave ? [0.13, -0.19] : [0.14, -0.22], hand);
    p.ball(skin, hand[0], hand[1] - 0.02, 0.03, 0.03, 0, 0.01);
  });
}

function drawBeast(pen: Pen, look: Look, kind: number, fur: string, extra: string) {
  const eye = contrastingColor(fur, [look.gold, look.ink, look.pale], 1.8);
  const belly = lerpColor(fur, look.pale, 0.55);
  if (kind === 0) {
    // A cat that pretends to be calm
    pen.limb(fur, 0.055, [-0.06, 0.37], [-0.17, 0.5], [-0.13, 0.64], [-0.22, 0.72]);
    pen.blob(fur, [[-0.13, 0.42], [-0.13, 0.27], [-0.07, 0.13], [0.07, 0.13], [0.13, 0.27], [0.13, 0.42]]);
    pen.ball(belly, 0, 0.32, 0.06, 0.09, 0, 0);
    pen.poly(fur, [[-0.13, 0], [-0.13, -0.15], [-0.04, -0.08], [0.04, -0.08], [0.13, -0.15], [0.13, 0]]);
    pen.ball(fur, 0, 0.025, 0.14, 0.115);
    for (const side of [-1, 1]) {
      pen.disc(eye, side * 0.055, 0.01, 0.028, 0.032);
      pen.disc(contrastingColor(eye, [look.ink, look.pale], 2), side * 0.055, 0.01, 0.01, 0.026);
      pen.line(eye, 0.009, [side * 0.05, 0.06], [side * 0.18, 0.05]);
      pen.box(fur, side * 0.055 - 0.028, 0.37, 0.056, 0.055, 0.02);
    }
    pen.disc(look.red, 0, 0.05, 0.016, 0.012);
    pen.line(extra, 0.034, [-0.075, 0.13], [0, 0.155], [0.075, 0.13]);
  } else if (kind === 1) {
    // Rabbit; its ears blow back in the wind
    for (const [dx, tone] of [[0.05, 0.16], [0, 0]]) {
      pen.blob(lerpColor(fur, look.ink, tone), [[dx - 0.04, -0.03], [dx - 0.02, -0.18], [dx + 0.1, -0.31], [dx + 0.17, -0.29], [dx + 0.12, -0.15], [dx + 0.05, -0.02]]);
    }
    pen.blob(extra, [[-0.1, 0.42], [-0.11, 0.27], [-0.05, 0.14], [0.06, 0.14], [0.1, 0.27], [0.1, 0.42]]);
    pen.blob(fur, [[-0.11, 0.02], [-0.04, -0.09], [0.08, -0.07], [0.14, 0.03], [0.07, 0.12], [-0.05, 0.12]]);
    pen.disc(contrastingColor(fur, [look.ink, look.pale], 2), 0.06, 0, 0.018);
    pen.disc(look.red, 0.138, 0.032, 0.016);
    pen.disc(lerpColor(fur, look.red, 0.4), 0.05, 0.06, 0.024, 0.016);
    pen.limb(lerpColor(fur, look.pale, 0.16), 0.045, [-0.01, 0.22], [0.12, 0.2], [0.09, 0.08]);
    pen.blob(lerpColor(fur, look.pale, 0.16), [[0.02, 0.36], [0.16, 0.36], [0.22, 0.43], [0.04, 0.45]]);
    pen.ball(look.pale, -0.12, 0.37, 0.04, 0.04);
  } else if (kind === 2) {
    // Snail with its own house
    pen.blob(belly, [[-0.22, 0.42], [-0.1, 0.35], [0.1, 0.35], [0.16, 0.22], [0.24, 0.2], [0.26, 0.3], [0.2, 0.42]]);
    for (const dx of [0, 0.05]) {
      pen.limb(belly, 0.016, [0.19 + dx, 0.22], [0.22 + dx, 0.1]);
      pen.disc(look.ink, 0.22 + dx, 0.09, 0.018);
    }
    pen.ball(fur, -0.02, 0.23, 0.17, 0.16);
    pen.ctx.beginPath();
    for (let i = 0; i <= 26; i++) pen.ctx.lineTo(-0.02 + Math.cos(i * 0.44) * 0.14 * (1 - i / 28), 0.23 + Math.sin(i * 0.44) * 0.135 * (1 - i / 28));
    pen.ctx.lineWidth = Math.max(0.02, 0.7 / pen.pixel);
    pen.ctx.strokeStyle = contrastingColor(fur, [look.pale, look.ink], 1.5);
    pen.ctx.stroke();
  } else {
    // Bear with a cup of tea
    for (const side of [-1, 1]) pen.ball(fur, side * 0.1, -0.09, 0.045, 0.045);
    pen.blob(fur, [[-0.15, 0.42], [-0.16, 0.26], [-0.08, 0.1], [0.08, 0.1], [0.16, 0.26], [0.15, 0.42]]);
    pen.ball(belly, 0, 0.29, 0.085, 0.1, 0, 0);
    pen.ball(fur, 0, 0, 0.135, 0.12);
    pen.ball(belly, 0.012, 0.045, 0.058, 0.045, 0, 0);
    pen.disc(contrastingColor(belly, [look.ink, look.pale], 2), 0.012, 0.025, 0.024, 0.017);
    for (const side of [-1, 1]) {
      pen.disc(contrastingColor(fur, [look.ink, look.pale], 1.7), side * 0.052, -0.02, 0.015);
      pen.ball(fur, side * 0.1, 0.43, 0.052, 0.045);
    }
    pen.limb(lerpColor(fur, look.pale, 0.16), 0.055, [-0.1, 0.18], [-0.05, 0.27], [0.05, 0.22]);
    pen.poly(extra, [[0.03, 0.13], [0.16, 0.13], [0.14, 0.22], [0.05, 0.22]], 0.012);
    pen.line(look.pale, 0.012, [0.08, 0.1], [0.1, 0.07], [0.08, 0.03]);
  }
}

/** A little seat on two strings under the parachute, with somebody on it */
function drawTraveller(pen: Pen, look: Look, rand: Rand) {
  const [kind, coat, hat, extra, skin, hair, bag] = rolls(rand, 7);
  const rope = lerpColor(look.pale, look.seed, 0.25);
  const bright = (roll: number, not: string) => contrastingColor(not, [pick(look.brights, roll), pick(look.brights, roll + 0.31 > 1 ? roll - 0.69 : roll + 0.31), look.pale, look.ink], 1.45);
  const face = pick(look.skins, skin);
  const clothes = contrastingColor(face, [bright(coat, look.sky), look.pale, look.ink], 1.5);
  const wear: Outfit = {
    coat: clothes,
    trousers: contrastingColor(clothes, [bright(hat, face), look.ink, look.pale], 1.35),
    hat: contrastingColor(face, [bright(extra, clothes), look.ink], 1.5),
    extra: contrastingColor(clothes, [bright(hair, clothes), look.gold, look.pale], 1.5),
    skin: face,
    hair: contrastingColor(face, [lerpColor(look.seed, look.ink, 0.5), look.ink, look.gold], 1.8),
  };
  const case_ = contrastingColor(look.sky, [lerpColor(look.red, look.gold, bag), bright(bag, look.sky)], 1.4);
  const wide = kind > 0.3 && kind < 0.42 ? 0.27 : 0.2;
  for (const side of [-1, 1]) pen.line(rope, 0.016, [0, -0.07], [side * wide * 0.7, 0.14], [side * wide, 0.42]);
  if (kind < 0.18) {
    drawPerson(pen, look, wear, -0.02, false, true);
    pen.line(rope, 0.014, [-wide, 0.43], [-wide - 0.03, 0.56]);
    drawSuitcase(pen, look, case_, -wide - 0.04, 0.58);
  } else if (kind < 0.3) {
    // With an umbrella, to be on the safe side
    pen.line(look.ink, 0.024, [0.24, 0.1], [0.3, -0.14], [0.35, -0.32]);
    pen.at(0.35, -0.3, 1, (p) => {
      p.form(wear.hat, (c) => {
        c.moveTo(-0.24, 0.04);
        c.bezierCurveTo(-0.2, -0.2, 0.2, -0.2, 0.24, 0.04);
        for (let i = 3; i >= 0; i--) c.quadraticCurveTo(-0.24 + (i + 0.5) * 0.12, -0.02, -0.24 + i * 0.12, 0.04);
        c.closePath();
      });
      for (const k of [-0.5, 0, 0.5]) p.line(lerpColor(wear.hat, look.pale, 0.5), 0.012, [0, -0.13], [k * 0.16, -0.08], [k * 0.24, 0.02]);
    }, 0.25);
    drawPerson(pen, look, wear, -0.02, false, true);
  } else if (kind < 0.42) {
    drawPerson(pen, look, { ...wear, coat: contrastingColor(face, [wear.hat, look.pale], 1.5) }, -0.13, true, false);
    drawPerson(pen, look, wear, 0.09, true, true);
  } else {
    const beast = kind < 0.58 ? 0 : kind < 0.74 ? 1 : kind < 0.86 ? 2 : 3;
    const fur = contrastingColor(look.sky, [[lerpColor(look.gold, look.red, 0.35), look.ink, look.pale][Math.floor(hat * 3)], look.pale, look.ink, look.gold], 1.6);
    drawBeast(pen, look, beast, beast === 2 ? bright(coat, look.sky) : fur, contrastingColor(fur, [pick(look.brights, extra), look.pale, look.red], 1.5));
    if (beast === 1 || beast === 3) {
      pen.line(rope, 0.014, [-wide, 0.43], [-wide - 0.02, 0.52]);
      drawSuitcase(pen, look, case_, -wide - 0.03, 0.54, 0.85);
    }
  }
  pen.box(look.seed, -wide - 0.04, 0.42, wide * 2 + 0.08, 0.045, 0.016);
}

// ── Meadow and village ──────────────────────────────────────────────────────

/** A house on y = 0, one unit wide. Kind 3 is the mill, 4 a tree, 5 a haystack. */
function drawFar(pen: Pen, look: Look, kind: number, wall: string, roof: string, tone: number) {
  const window = lerpColor(look.gold, look.pale, 0.3);
  if (kind === 4) {
    pen.box(lerpColor(look.seed, look.ink, 0.3), -0.05, -0.4, 0.1, 0.4, 0);
    pen.blob(lerpColor(look.green, tone < 0.5 ? look.ink : look.pale, 0.14), tone < 0.4 ? [[0, -1.35], [0.2, -0.9], [0.24, -0.4], [0, -0.26], [-0.24, -0.4], [-0.2, -0.9]] : [[0, -1.05], [0.36, -0.82], [0.4, -0.48], [0, -0.3], [-0.4, -0.48], [-0.36, -0.82]]);
  } else if (kind === 5) {
    pen.blob(lerpColor(look.gold, look.seed, 0.2), [[-0.4, 0], [-0.36, -0.36], [0, -0.66], [0.36, -0.36], [0.4, 0]]);
    for (const x of [-0.18, 0.02, 0.2]) pen.line(lerpColor(look.gold, look.ink, 0.45), 0.03, [x, -0.42], [x * 1.4, -0.08]);
  } else if (kind === 3) {
    pen.poly(wall, [[-0.26, 0], [-0.17, -0.9], [0.17, -0.9], [0.26, 0]]);
    pen.form(roof, (c) => c.arc(0, -0.88, 0.22, Math.PI, TAU));
    pen.box(lerpColor(look.seed, look.ink, 0.3), -0.07, -0.26, 0.14, 0.26, 0.05);
    for (let i = 0; i < 4; i++) {
      pen.at(0, -0.92, 1, (p) => {
        p.line(look.ink, 0.045, [0, 0], [0, -0.66]);
        p.box(look.pale, 0.02, -0.66, 0.15, 0.48, 0, 0.03);
      }, tone + (i / 4) * TAU);
    }
    pen.disc(look.ink, 0, -0.92, 0.06);
  } else {
    const h = [0.46, 0.62, 0.4][kind];
    if (kind === 1) pen.box(lerpColor(roof, look.ink, 0.3), 0.18, -h - 0.42, 0.12, 0.3, 0);
    pen.box(wall, -0.42, -h, 0.84, h, 0);
    pen.poly(roof, [[-0.52, -h + 0.03], [-0.3, -h - 0.36], [0.3, -h - 0.36], [0.52, -h + 0.03]]);
    pen.box(lerpColor(look.seed, look.ink, 0.35), -0.08, -0.28, 0.16, 0.28, 0);
    for (const x of [-0.28, 0.2]) pen.box(window, x, -h + 0.12, 0.13, 0.14, 0, 0.03);
  }
}

/** Toothed leaf from the ground at (0, 0) towards (long, up) */
function drawLeaf(pen: Pen, look: Look, color: string, long: number, up: number) {
  const n = 5;
  const spine = (t: number): Dot => [long * t, up * Math.sin(t * Math.PI * 0.62)];
  const edge = (side: number) =>
    Array.from({ length: n * 2 }, (_, i): Dot => {
      const t = (i + 0.4) / (n * 2);
      const [x, y] = spine(t);
      const w = (i % 2 ? 0.045 : 0.014) * Math.sin(t * Math.PI * 0.86 + 0.24);
      return [x - Math.sign(long) * (i % 2 ? 0.014 : 0), y + side * w];
    });
  pen.poly(color, [...edge(-1), spine(1), ...edge(1).reverse()]);
  pen.line(lerpColor(color, look.pale, 0.4), 0.005, spine(0), spine(0.5), spine(0.92));
}

function drawBloom(pen: Pen, look: Look, open: boolean) {
  pen.blob(look.green, [[-0.34, 0.1], [-0.16, 0.46], [0.16, 0.46], [0.34, 0.1]]);
  if (open) {
    for (const [r, n, tone] of [[1, 17, 0], [0.7, 13, 0.24], [0.4, 9, 0.44]]) {
      pen.form(lerpColor(look.gold, look.pale, tone), (c) => {
        for (let i = 0; i <= n * 2; i++) {
          const a = (i / (n * 2)) * TAU;
          const far = r * (i % 2 ? 0.74 : 1);
          c.lineTo(Math.cos(a) * far, Math.sin(a) * far * 0.62 - 0.06);
        }
      }, tone ? 0.025 : 0.05);
    }
  } else pen.blob(look.gold, [[-0.24, 0.1], [-0.3, -0.36], [-0.1, -0.24], [0, -0.44], [0.12, -0.24], [0.3, -0.36], [0.24, 0.1]]);
}

function drawFence(pen: Pen, look: Look, points: readonly Dot[]) {
  const wood = lerpColor(look.pale, look.seed, 0.24);
  for (const dy of [-0.036, -0.016]) pen.limb(wood, 0.006, ...points.map(([x, y]): Dot => [x, y + dy]));
  for (const [x, y] of points) pen.poly(wood, [[x - 0.005, y + 0.006], [x - 0.005, y - 0.05], [x, y - 0.058], [x + 0.005, y - 0.05], [x + 0.005, y + 0.006]]);
}

// scheme-mode: semantic — sky, meadow and flowers by hue, coats and suitcases from the strong colours, seeds from the lightest colour
export const dandelionSeedTravellers: PatternGenerator = {
  name: 'dandelion-seed-travellers',
  displayName: 'Dandelion Seed Travellers',
  description:
    'Dandelion clocks let their seeds go, and tiny travellers ride along: people with suitcases and umbrellas, cats, rabbits, bears and a snail drift with one wind over meadows, fences and a far village. Blowball, parachute, wish, star.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const clockSize = getParam(options, paramDefs, 'clockSize');
    const windborne = getParam(options, paramDefs, 'windborne');
    const travellers = getParam(options, paramDefs, 'travellers');
    // Seeds shrink more slowly than the slider grows, so the travellers stay readable.
    const granularity = getParam(options, paramDefs, 'granularity') ** 0.72;
    const place = forkPlaces(rand);
    const { width, height } = enterVisibleFrame(ctx, options);
    const unit = Math.min(width, height) / granularity;

    const byLight = [bg, ...fgColors].sort((a, b) => lightness(b) - lightness(a));
    const [pale, ink] = [byLight[0], byLight[byLight.length - 1]];
    const night = contrastRatio(bg, '#ffffff') > contrastRatio(bg, '#000000');
    const strong = withoutColor(withoutColor(fgColors, ink), pale);
    const single = new Set([ink, pale, ...strong]).size < 3;
    const brights = single ? (night ? [0.88, 0.5, 0.7] : [0.1, 0.6, 0.34]).map((by) => lerpColor(ink, pale, by)) : [...new Set(strong)];
    const paint = paintBox(brights, bg);
    const [red, gold, green, blue] = [paint(5, 0.4), paint(46, 0), paint(125, 0.5), paint(212, 0.8)];
    // Fine white threads need a sky that is dark enough for them.
    const deepen = (color: string, ratio: number) => {
      let deep = color;
      for (let i = 0; i < 8 && contrastRatio(deep, pale) < ratio; i++) deep = lerpColor(deep, ink, 0.12);
      return deep;
    };
    const sky = deepen(lerpColor(bg, single ? ink : blue, night ? (single ? 0 : 0.34) : 0.56), 2.7);
    const meadow = deepen(lerpColor(green, single ? ink : sky, single ? (night ? 0.62 : 0.2) : 0.2), 3.1);
    const warm = hasWarmth(fgColors) && !single;
    const look: Look = {
      ink,
      pale,
      sky,
      meadow,
      gold,
      red,
      green: lerpColor(green, pale, single ? 0.1 : 0.12),
      seed: lerpColor(lerpColor(red, gold, 0.6), ink, 0.34),
      brights,
      skins: warm ? ['#8a573a', '#d39a70', '#6b4027', '#efc19a'] : [0.86, 0.56, 0.72].map((by) => lerpColor(ink, pale, by)),
    };
    const [mirror, sunRoll, hillRoll, clockRoll] = rolls(place(0), 4);

    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, width, height);
    ctx.translate(width / 2, height / 2);
    ctx.scale(mirror < 0.5 ? unit : -unit, unit);
    const pen = new Pen(ctx, ink, unit, 0.0038);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];
    const small = unit < 260;
    const horizon = -halfY + 0.63 * (halfY / 0.5) ** 0.62;

    // Sky: a low sun, bands of light and long clouds that the wind has combed
    const [sunX, sunY] = [(sunRoll - 0.5) * halfX * 1.2, horizon - 0.2];
    for (const [r, by] of [[0.42, 0.06], [0.29, 0.1], [0.19, 0.18]]) pen.disc(withAlpha(gold, by * (night ? 0.8 : 1.3)), sunX, sunY, r);
    pen.disc(lerpColor(gold, pale, 0.35), sunX, sunY, 0.105);
    const cloudCell = 0.62;
    for (let i = Math.floor(-halfX / cloudCell) - 1; i * cloudCell < halfX + cloudCell; i++) {
      for (let k = 0; -halfY + k * 0.24 < horizon - 0.16; k++) {
        const [u, v, size, keep] = rolls(place(1, i, k), 4);
        if (keep > 0.72) continue;
        const [x, y, s] = [(i + u) * cloudCell, -halfY + (k + 0.2 + v * 0.6) * 0.24, 0.1 + size * 0.1];
        pen.form(lerpColor(sky, pale, night ? 0.13 : 0.24), (c) => {
          for (const [dx, dy, rx, ry] of [[0, 0, 1.3, 0.16], [-0.4, -0.12, 0.5, 0.24], [0.16, -0.2, 0.44, 0.28], [0.7, -0.04, 0.6, 0.14]]) {
            c.moveTo(x + (dx + rx) * s, y + dy * s);
            c.ellipse(x + dx * s, y + dy * s, rx * s, ry * s, 0, 0, TAU);
          }
        }, 0);
      }
    }

    // Far hills with the village
    const far = (x: number) => horizon - 0.035 * Math.sin(x * 2.1 + hillRoll * TAU) - 0.02 * Math.sin(x * 4.7 + hillRoll * 9);
    const land = (crest: (x: number) => number, color: string) => {
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.moveTo(-halfX - 0.05, halfY + 0.05);
      for (let x = -halfX - 0.05; x < halfX + 0.08; x += 0.03) ctx.lineTo(x, crest(x));
      ctx.lineTo(halfX + 0.08, halfY + 0.05);
      ctx.fill();
    };
    land((x) => far(x + 2) - 0.05, lerpColor(meadow, sky, 0.66));
    const roofs = [red, lerpColor(red, gold, 0.4), pick(brights, hillRoll)];
    const lot = 0.085;
    const village = (row: number, crest: (x: number) => number, sparse: number) => {
      for (let i = Math.floor(-halfX / lot) - 1; i * lot < halfX + lot; i++) {
        const [u, kindRoll, wallRoll, roofRoll, tone, block] = rolls(place(2, i, row), 6);
        const x = (i + 0.3 + u * 0.4) * lot;
        const crowd = Math.sin(x * 2.6 + hillRoll * 12 + row * 2) > sparse;
        if (!crowd && kindRoll < 0.55) continue;
        const kind = mod(i + row * 4, 9) === 4 ? 3 : crowd ? (kindRoll < 0.62 ? Math.floor(block * 3) : kindRoll < 0.9 ? 4 : 5) : kindRoll < 0.9 ? 4 : 5;
        const size = kind === 3 ? 0.13 : 0.075 + tone * 0.015;
        const wallColor = lerpColor(pale, gold, wallRoll * 0.3);
        pen.at(x, crest(x) + 0.012, size, (p) => drawFar(p, look, kind, wallColor, pick(roofs, roofRoll), tone), 0, false, 0.03);
      }
    };
    village(0, far, -0.35);
    land(far, lerpColor(meadow, sky, 0.36));

    // Rows of meadow, each with a crest that carries clocks, flowers and grass
    interface Head {
      x: number;
      y: number;
      r: number;
    }
    const heads: Head[] = [];
    const gap = 0.29;
    const rows = Math.max(2, Math.ceil((halfY - horizon) / gap) + 1);
    const span = 0.36;
    for (let row = 1; row <= rows; row++) {
      const [wave, sway] = rolls(place(3, row), 2);
      const base = horizon + row * gap - 0.08;
      const crest = (x: number) => base - 0.03 * Math.sin(x * 2.4 + wave * TAU) - 0.012 * Math.sin(x * 6 + sway * TAU);
      const field = lerpColor(meadow, row % 2 ? ink : sky, row % 2 ? 0.07 : 0.1);
      if (row === 1) {
        const step = 0.1;
        const posts: Dot[] = [];
        for (let i = Math.floor(-halfX / step) - 1; i * step < halfX + step; i++) posts.push([i * step, mix(far(i * step), crest(i * step), 0.52)]);
        drawFence(pen, look, posts);
      }
      // A second village after a few meadows keeps the story going in a tall picture.
      const settled = row % 4 === 3;
      if (settled) village(row, (x) => crest(x) + 0.01, 0);
      land(crest, field);
      if (settled) {
        const posts: Dot[] = [];
        for (let i = Math.floor(-halfX / 0.1) - 1; i * 0.1 < halfX + 0.1; i++) posts.push([i * 0.1, crest(i * 0.1) + 0.085]);
        drawFence(pen, look, posts);
      }
      // Tufts, small flowers and leaves on the slope
      const cell = 0.075;
      for (let i = Math.floor(-halfX / cell) - 1; i * cell < halfX + cell; i++) {
        for (let k = 0; k < 4; k++) {
          const [u, v, kind, tone] = rolls(place(4, row, i, k), 4);
          const x = (i + u) * cell;
          const y = crest(x) + (k + v * 0.8) * 0.075;
          if (kind < 0.5) for (const dx of [-0.013, 0, 0.012]) pen.line(lerpColor(field, tone < 0.5 ? pale : ink, 0.22), 0.0036, [x + dx * 0.3, y], [x + dx + 0.004, y - 0.02], [x + dx * 1.7 + 0.012, y - 0.035]);
          else if (kind > 0.88 && !small) {
            const petal = contrastingColor(field, [tone < 0.4 ? gold : tone < 0.7 ? red : pale, pale], 1.5);
            for (let q = 0; q < 5; q++) pen.disc(petal, x + Math.cos(q * 1.257) * 0.0075, y + Math.sin(q * 1.257) * 0.006, 0.0055);
            pen.disc(contrastingColor(petal, [gold, pale, ink], 1.3), x, y, 0.004);
          }
        }
      }
      for (let i = Math.floor(-halfX / span) - 1; !settled && i * span < halfX + span; i++) {
        const own = place(5, row, i);
        const [u, tall, sizeRoll, tone, bloomX, bloomTall, open, second, third] = rolls(own, 9);
        const x = (i + 0.5 + (u - 0.5) * 0.4 + (row % 2) * 0.5) * span;
        const tier = mod(i + row + Math.floor(clockRoll * 3), 3);
        const y = crest(x) + 0.035;
        const r = [0.142, 0.1, 0.066][tier] * (0.94 + sizeRoll * 0.14) * clockSize;
        const long = [0.29, 0.25, 0.17][tier] + tall * 0.07;
        const top: Dot = [x + long * 0.16, y - long];
        // Golden flowers and buds beside it
        for (const [bx, high, size, isOpen] of [[bloomX, bloomTall, 0.034, open < 0.7], [bloomX + 0.45, second, 0.027, third < 0.5]] as const) {
          const fx = x + (0.22 + mod(bx, 1) * 0.66) * span;
          const fy = crest(fx) + 0.03;
          const end: Dot = [fx + 0.016, fy - 0.07 - high * 0.09];
          pen.limb(look.green, 0.0068, [fx, fy], [fx - 0.004, mix(fy, end[1], 0.5)], end);
          pen.at(end[0], end[1], size, (p) => drawBloom(p, look, isOpen), 0.2, false, 0.06);
        }
        for (const [reach, up] of [[-0.13, -0.05], [0.15, -0.06], [-0.075, -0.085], [0.08, -0.095]]) pen.at(x, y, 0.72 + tier * -0.08, (p) => drawLeaf(p, look, lerpColor(look.green, Math.abs(reach) > 0.1 ? ink : gold, 0.16), reach, up), 0, false, 0.0045);
        const stem = contrastingColor(field, [0, 0.25, 0.45].map((by) => lerpColor(lerpColor(look.green, tone < 0.5 ? red : gold, 0.22), pale, by)), 1.4);
        pen.limb(stem, 0.0125 - tier * 0.0022, [x, y], [x - 0.012, mix(y, top[1], 0.45)], top);
        pen.line(lerpColor(stem, pale, 0.45), 0.003, [x - 0.002, y - 0.02], [x - 0.0145, mix(y, top[1], 0.45)], [top[0] - 0.003, top[1] + 0.02]);
        const gone = clamp(windborne * (0.7 + third * 0.6) * (tier === 2 ? 0.55 : 1));
        pen.at(top[0], top[1], r, (p) => drawClock(p, look, gone, own), 0, false, 0.03);
        heads.push({ x: top[0], y: top[1], r });
      }
    }

    // Everybody who is on the way. One wind carries all of them.
    const lane = 0.25;
    const flyers: Head[] = [];
    const lean = 0.2;
    const free = (x: number, y: number, r: number, list: readonly Head[]) => list.every((other) => Math.hypot(other.x - x, other.y - y) > other.r + r);
    const riders: (() => void)[] = [];
    for (let k = Math.floor(-halfY / lane) - 1; k * lane < halfY; k++) {
      for (let i = Math.floor(-halfX / lane) - 1; i * lane < halfX + lane; i++) {
        const own = place(6, i, k);
        const [u, v, sizeRoll, who, spin, tilt, keep] = rolls(own, 7);
        const x = (i + (k % 2 ? 0.5 : 0) + 0.24 + u * 0.52) * lane;
        const y = (k + 0.24 + v * 0.52) * lane;
        const size = (sizeRoll < 0.4 ? 0.205 : 0.155) * (small ? 1.08 : 1);
        const rides = who < travellers;
        if (keep > 0.5 + windborne * 0.5 || !free(x, y, size * 0.5, heads) || !free(x, y, size * 0.42, flyers)) continue;
        if (y > horizon + gap * 0.9 && y > halfY - 0.12) continue;
        flyers.push({ x, y, r: size * 0.56 });
        riders.push(() =>
          pen.at(x, y, rides ? size : size * 0.8, (p) => {
            drawSeed(p, look, spin, rides);
            if (rides) drawTraveller(p, look, own);
          }, lean + (tilt - 0.5) * 0.24, false, 0.0125),
        );
      }
    }
    const drift = 0.085;
    for (let k = Math.floor(-halfY / drift) - 1; k * drift < halfY; k++) {
      for (let i = Math.floor(-halfX / drift) - 1; i * drift < halfX + drift; i++) {
        const [u, v, keep, spin, size, tilt] = rolls(place(7, i, k), 6);
        const [x, y] = [(i + u) * drift, (k + v) * drift];
        // More of them fly in the lee of the clocks.
        const lee = heads.some((head) => x > head.x && x < head.x + 0.45 && Math.abs(y - head.y + (x - head.x) * 0.5) < 0.13);
        if (keep > windborne * (lee ? 0.75 : 0.3) || !free(x, y, 0.02, heads) || !free(x, y, 0.03, flyers)) continue;
        pen.at(x, y, 0.034 + size * 0.03, (p) => drawSeed(p, look, spin, false), lean + 0.12 + (tilt - 0.5) * 0.7, false, 0.02);
      }
    }
    // Curls of wind
    for (let i = Math.floor(-halfX / 0.7) - 1; i * 0.7 < halfX + 0.7; i++) {
      for (let k = 0; k * 0.3 - halfY < halfY; k++) {
        const [u, v, keep, long] = rolls(place(8, i, k), 4);
        if (keep > 0.4 + windborne * 0.5) continue;
        const [x, y, l] = [(i + u) * 0.7, -halfY + (k + v) * 0.3, 0.2 + long * 0.2];
        ctx.globalAlpha = 0.5;
        pen.line(pale, 0.0036, [x, y], [x + l * 0.4, y - 0.022], [x + l * 0.8, y + 0.006], [x + l, y - 0.02], [x + l * 0.985, y - 0.05], [x + l * 0.93, y - 0.045], [x + l * 0.945, y - 0.025]);
        ctx.globalAlpha = 1;
      }
    }
    for (const rider of riders) rider();
    ctx.restore();
  },
};
