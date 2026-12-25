import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  contrastRatio,
  getParam,
  getStaticParamKeys,
  hexToRgb,
  lerpColor,
  randomizeDefaults,
  withAlpha,
} from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'wheelSize', label: 'Wheel Size', min: 0.8, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'cabins', label: 'Cabins', min: 8, max: 18, step: 1, defaultValue: 12 },
  { type: 'slider', key: 'bulbs', label: 'Light Bulbs', min: 0.5, max: 1.6, step: 0.05, defaultValue: 1 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];

const pick = <T,>(items: readonly T[], roll: number): T => items[Math.min(items.length - 1, Math.floor(roll * items.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const mix = (a: number, b: number, t: number) => a + (b - a) * t;

function poly(ctx: Ctx, color: string, points: readonly Dot[]) {
  ctx.fillStyle = color;
  ctx.beginPath();
  points.forEach(([x, y]) => ctx.lineTo(x, y));
  ctx.closePath();
  ctx.fill();
}

function line(ctx: Ctx, color: string, width: number, points: readonly Dot[]) {
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.beginPath();
  points.forEach(([x, y]) => ctx.lineTo(x, y));
  ctx.stroke();
}

function strokes(ctx: Ctx, color: string, width: number, segments: readonly (readonly [Dot, Dot])[]) {
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.beginPath();
  for (const [from, to] of segments) {
    ctx.moveTo(from[0], from[1]);
    ctx.lineTo(to[0], to[1]);
  }
  ctx.stroke();
}

function rect(ctx: Ctx, color: string, x: number, y: number, w: number, h: number, r: number | number[] = 0) {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
  ctx.fill();
}

function disc(ctx: Ctx, color: string, x: number, y: number, r: number) {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.arc(x, y, r, 0, TAU);
  ctx.fill();
}

function ring(ctx: Ctx, color: string, width: number, x: number, y: number, r: number) {
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.beginPath();
  ctx.arc(x, y, r, 0, TAU);
  ctx.stroke();
}

// ── Cabins: they hang from the pivot at the origin and are one unit wide ─────

interface CabinPaint {
  body: string;
  trim: string;
  roof: string;
  halo: string;
  line: string;
  window: string;
  people: readonly string[];
}

function drawCabin(ctx: Ctx, kind: number, { body, trim, roof, halo, line: edge, window, people }: CabinPaint, riders: readonly number[], halfHalo: number) {
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  const heads = (y: number, r: number) => {
    [-0.17, 0.17].forEach((x, i) => {
      if (riders[i] < 0.3) return;
      const color = people[Math.floor(riders[i] * 97) % people.length];
      disc(ctx, color, x, y, r);
      rect(ctx, pick([trim, roof, edge], riders[i + 2]), x - r * 1.35, y + r * 0.8, r * 2.7, 0.3, r);
      ctx.fillStyle = edge;
      ctx.beginPath();
      ctx.arc(x, y - r * 0.12, r * 1.06, Math.PI, TAU);
      ctx.fill();
    });
  };
  if (kind === 0) {
    // An open bucket below an umbrella roof.
    const bowl = () => {
      ctx.beginPath();
      ctx.moveTo(-0.44, 0.62);
      ctx.lineTo(0.44, 0.62);
      ctx.bezierCurveTo(0.44, 0.98, 0.24, 1.04, 0, 1.04);
      ctx.bezierCurveTo(-0.24, 1.04, -0.44, 0.98, -0.44, 0.62);
      ctx.closePath();
    };
    const canopy = () => {
      ctx.beginPath();
      ctx.moveTo(-0.5, 0.26);
      ctx.quadraticCurveTo(-0.36, -0.08, 0, -0.12);
      ctx.quadraticCurveTo(0.36, -0.08, 0.5, 0.26);
      ctx.closePath();
    };
    ctx.strokeStyle = halo;
    ctx.lineWidth = halfHalo * 2;
    bowl();
    ctx.stroke();
    canopy();
    ctx.stroke();
    for (const x of [-0.36, 0.36]) line(ctx, edge, 0.05, [[x * 0.92, 0.2], [x, 0.66]]);
    heads(0.47, 0.095);
    ctx.fillStyle = body;
    bowl();
    ctx.fill();
    rect(ctx, trim, -0.47, 0.6, 0.94, 0.09, 0.045);
    for (const x of [-0.24, 0, 0.24]) disc(ctx, trim, x, 0.82, 0.045);
    ctx.save();
    canopy();
    ctx.clip();
    ctx.fillStyle = roof;
    ctx.fillRect(-0.5, -0.15, 1, 0.45);
    ctx.fillStyle = trim;
    for (const [a, b] of [[-0.3, -0.11], [0.11, 0.3]] as const) {
      ctx.beginPath();
      ctx.moveTo(0, -0.13);
      ctx.quadraticCurveTo(a * 1.05, 0, a, 0.28);
      ctx.lineTo(b, 0.28);
      ctx.quadraticCurveTo(b * 0.9, 0, 0, -0.13);
      ctx.fill();
    }
    ctx.restore();
    for (let i = 0; i < 5; i++) {
      ctx.fillStyle = i % 2 ? trim : roof;
      ctx.beginPath();
      ctx.arc(-0.4 + i * 0.2, 0.25, 0.1, 0, Math.PI);
      ctx.fill();
    }
  } else if (kind === 1) {
    // A round closed gondola.
    disc(ctx, halo, 0, 0.55, 0.5 + halfHalo);
    line(ctx, edge, 0.07, [[0, 0], [0, 0.12]]);
    heads(0.5, 0.09);
    ctx.save();
    ctx.beginPath();
    ctx.arc(0, 0.55, 0.5, 0, TAU);
    ctx.clip();
    ctx.fillStyle = body;
    ctx.fillRect(-0.5, 0, 1, 1.1);
    rect(ctx, window, -0.36, 0.3, 0.72, 0.34, 0.09);
    heads(0.5, 0.09);
    ctx.fillStyle = body;
    ctx.fillRect(-0.5, 0.64, 1, 0.5);
    ctx.fillRect(-0.025, 0.28, 0.05, 0.38);
    ctx.fillStyle = trim;
    ctx.fillRect(-0.5, 0.7, 1, 0.1);
    ctx.fillStyle = roof;
    ctx.fillRect(-0.5, 0, 1, 0.22);
    ctx.restore();
  } else {
    // A box with a pointed roof and a scalloped edge.
    const outline: Dot[] = [[-0.38, 0.28], [-0.48, 0.28], [0, -0.1], [0.48, 0.28], [0.38, 0.28], [0.32, 1.02], [-0.32, 1.02]];
    line(ctx, halo, halfHalo * 2, [...outline, outline[0]]);
    poly(ctx, window, [[-0.36, 0.28], [0.36, 0.28], [0.34, 0.68], [-0.34, 0.68]]);
    heads(0.52, 0.09);
    poly(ctx, body, [[-0.36, 0.64], [0.36, 0.64], [0.32, 1.02], [-0.32, 1.02]]);
    for (const x of [-0.36, 0, 0.36]) line(ctx, body, 0.05, [[x, 0.3], [x * 0.97, 0.66]]);
    poly(ctx, trim, [[-0.345, 0.76], [0.345, 0.76], [0.338, 0.86], [-0.338, 0.86]]);
    poly(ctx, roof, [[0, -0.1], [0.5, 0.29], [-0.5, 0.29]]);
    for (let i = 0; i < 4; i++) {
      ctx.fillStyle = i % 2 ? trim : roof;
      ctx.beginPath();
      ctx.arc(-0.36 + i * 0.24, 0.28, 0.12, 0, Math.PI);
      ctx.fill();
    }
  }
}

// ── Fair: everything stands on the origin ────────────────────────────────────

interface FairTones {
  pale: string;
  ink: string;
  sky: string;
  lamp: string;
  colors: readonly string[];
  line: string;
}

/** A round tent, one unit wide, with a striped roof and wall. */
function drawTent(ctx: Ctx, color: string, second: string, { ink, sky, colors, line: edge }: FairTones, high: number, flag: number, halo: number) {
  const [eave, top] = [-0.36, -high];
  ctx.lineJoin = 'round';
  line(ctx, sky, halo * 2, [[-0.42, 0], [-0.42, eave], [-0.53, eave], [0, top], [0.53, eave], [0.42, eave], [0.42, 0]]);
  rect(ctx, second, -0.42, eave, 0.84, -eave);
  for (let i = 0; i < 7; i += 2) rect(ctx, color, -0.42 + i * 0.12, eave, 0.12, -eave);
  // The way in, with its two flaps.
  poly(ctx, lerpColor(ink, color, 0.12), [[-0.13, 0], [-0.09, eave * 0.86], [0.09, eave * 0.86], [0.13, 0]]);
  for (const way of [-1, 1]) poly(ctx, lerpColor(second, ink, 0.18), [[0, eave * 0.9], [way * 0.11, eave * 0.86], [way * 0.17, 0], [way * 0.1, eave * 0.32]]);
  const slope = (t: number, base: number): Dot => [base * t, top + (eave - top) * (t ** 0.86)];
  const stripes = 7;
  for (let i = 0; i < stripes; i++) {
    const [a, b] = [-0.53 + (i / stripes) * 1.06, -0.53 + ((i + 1) / stripes) * 1.06];
    ctx.fillStyle = i % 2 ? second : color;
    ctx.beginPath();
    ctx.moveTo(0, top);
    for (let q = 1; q <= 6; q++) ctx.lineTo(...slope(q / 6, a));
    ctx.lineTo(b, eave);
    for (let q = 6; q >= 1; q--) ctx.lineTo(...slope(q / 6, b));
    ctx.fill();
    ctx.beginPath();
    ctx.arc((a + b) / 2, eave - 0.004, (b - a) / 2, 0, Math.PI);
    ctx.fill();
  }
  line(ctx, edge, 0.018, [[0, top + 0.01], [0, top - 0.17]]);
  poly(ctx, pick(colors, flag), [[0, top - 0.17], [0.17, top - 0.125], [0, top - 0.075]]);
}

/** A stall with an awning, one unit wide. */
function drawStall(ctx: Ctx, color: string, second: string, { pale, ink, sky, lamp, colors, line: edge }: FairTones, goods: readonly number[], halo: number) {
  rect(ctx, sky, -0.47 - halo, -0.95 - halo, 0.94 + halo * 2, 0.95 + halo, 0.05);
  rect(ctx, lerpColor(ink, color, 0.22), -0.4, -0.72, 0.8, 0.5);
  rect(ctx, withAlpha(lamp, 0.3), -0.4, -0.72, 0.8, 0.5);
  for (let i = 0; i < 4; i++) {
    const x = -0.28 + i * 0.187;
    disc(ctx, pick(colors, goods[i]), x, -0.44, 0.066);
    if (goods[i] > 0.5) poly(ctx, pick(colors, goods[i]), [[x - 0.05, -0.47], [x - 0.04, -0.56], [x, -0.5], [x + 0.04, -0.56], [x + 0.05, -0.47]]);
  }
  for (const x of [-0.42, 0.38]) rect(ctx, edge, x, -0.74, 0.04, 0.74);
  rect(ctx, pale, -0.46, -0.33, 0.92, 0.06, 0.015);
  rect(ctx, color, -0.43, -0.27, 0.86, 0.27);
  for (let i = 0; i < 4; i++) poly(ctx, second, [[-0.32 + i * 0.215, -0.23], [-0.25 + i * 0.215, -0.135], [-0.32 + i * 0.215, -0.04], [-0.39 + i * 0.215, -0.135]]);
  for (let i = 0; i < 7; i++) {
    const [a, b] = [mix(-0.36, 0.36, i / 7), mix(-0.36, 0.36, (i + 1) / 7)];
    const [c, d] = [mix(-0.5, 0.5, i / 7), mix(-0.5, 0.5, (i + 1) / 7)];
    poly(ctx, i % 2 ? second : color, [[a, -0.96], [b, -0.96], [d, -0.72], [c, -0.72]]);
    ctx.beginPath();
    ctx.arc((c + d) / 2, -0.725, (d - c) / 2, 0, Math.PI);
    ctx.fill();
  }
}

/** A roundabout with horses, one unit wide. */
function drawRoundabout(ctx: Ctx, color: string, second: string, { pale, ink, sky, lamp, colors, line: edge }: FairTones, mine: readonly number[], halo: number) {
  line(ctx, sky, halo * 2, [[-0.46, 0], [-0.46, -0.62], [-0.52, -0.66], [0, -0.98], [0.52, -0.66], [0.46, -0.62], [0.46, 0]]);
  rect(ctx, lerpColor(ink, color, 0.3), -0.44, -0.62, 0.88, 0.56);
  rect(ctx, withAlpha(lamp, 0.25), -0.44, -0.62, 0.88, 0.56);
  rect(ctx, second, -0.1, -0.62, 0.2, 0.56);
  for (const x of [-0.05, 0.01]) rect(ctx, color, x, -0.62, 0.035, 0.56);
  ctx.lineCap = 'round';
  [-0.3, 0.02, 0.33].forEach((x, i) => {
    const y = -0.24 + (i === 1 ? 0.045 : -0.04) * (mine[0] < 0.5 ? 1 : -1);
    const coat = i === 1 ? pale : pick(withoutColor(colors, color), mine[1 + i]);
    line(ctx, lerpColor(lamp, pale, 0.3), 0.018, [[x, -0.62], [x, -0.07]]);
    ctx.strokeStyle = coat;
    line(ctx, coat, 0.032, [[x - 0.07, y + 0.03], [x - 0.115, y + 0.1]]);
    line(ctx, coat, 0.032, [[x + 0.06, y + 0.03], [x + 0.12, y + 0.08]]);
    rect(ctx, coat, x - 0.1, y - 0.045, 0.19, 0.09, 0.045);
    poly(ctx, coat, [[x + 0.03, y - 0.02], [x + 0.08, y - 0.15], [x + 0.165, y - 0.105], [x + 0.155, y - 0.075], [x + 0.11, y - 0.085], [x + 0.095, y + 0.02]]);
    line(ctx, coat, 0.026, [[x - 0.09, y - 0.02], [x - 0.14, y + 0.045]]);
    rect(ctx, contrastingColor(coat, [color, second, ink], 1.6), x - 0.04, y - 0.055, 0.07, 0.045, 0.012);
  });
  rect(ctx, color, -0.5, -0.075, 1, 0.075, 0.012);
  rect(ctx, second, -0.5, -0.05, 1, 0.02);
  for (let i = 0; i < 9; i++) {
    const [a, b] = [mix(-0.53, 0.53, i / 9), mix(-0.53, 0.53, (i + 1) / 9)];
    poly(ctx, i % 2 ? second : color, [[0, -1], [b, -0.66], [a, -0.66]]);
    ctx.beginPath();
    ctx.arc((a + b) / 2, -0.665, (b - a) / 2, 0, Math.PI);
    ctx.fill();
  }
  disc(ctx, lamp, 0, -1.01, 0.035);
  line(ctx, edge, 0.012, [[0, -1.03], [0, -1.1]]);
}

function drawVisitor(ctx: Ctx, coat: string, skin: string, legs: string, hair: string, balloon: string | null, lean: number) {
  ctx.lineCap = 'round';
  strokes(ctx, legs, 0.13, [[[-0.07, -0.05], [-0.04, -0.4]], [[0.09, -0.05], [0.04, -0.4]]]);
  poly(ctx, coat, [[-0.17, -0.34], [-0.13, -0.72], [0.13, -0.72], [0.17, -0.34]]);
  line(ctx, coat, 0.09, [[0.1, -0.66], balloon ? [0.24, -0.8] : [0.18, -0.42]]);
  disc(ctx, skin, 0, -0.86, 0.12);
  ctx.fillStyle = hair;
  ctx.beginPath();
  ctx.arc(0, -0.88, 0.128, Math.PI * 0.94, Math.PI * 2.06);
  ctx.fill();
  if (balloon) {
    line(ctx, legs, 0.022, [[0.24, -0.8], [0.24 + lean, -1.44]]);
    disc(ctx, balloon, 0.24 + lean, -1.62, 0.19);
  }
}

interface WheelPaint {
  rim: string;
  spoke: string;
  accent: string;
  lights: readonly string[];
  glow: boolean;
  halo: string;
}

// scheme-mode: semantic — wheels, tents and cabins in foreground colours, evening skies from the darkest colour
export const ferrisWheelLights: PatternGenerator = {
  name: 'ferris-wheel-lights',
  displayName: 'Ferris Wheel Lights',
  description:
    'A fairground with one huge Ferris wheel and smaller ones, light bulbs that change size along the rims, cabins that hang level, striped tents, stalls, a roundabout, stars and fireworks. Carnival, funfair, night.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const wheelSize = getParam(options, paramDefs, 'wheelSize');
    const cabins = getParam(options, paramDefs, 'cabins');
    const bulbs = getParam(options, paramDefs, 'bulbs');
    const granularity = getParam(options, paramDefs, 'granularity');

    const unit = Math.min(width, height) / granularity / 1.12;
    const px = 1 / unit;
    const place = forkPlaces(rand);
    const scene = rolls(forkRand(rand), 8);

    // ── Colours ──
    const all = [bg, ...fgColors].sort((p, q) => contrastRatio(q, '#000000') - contrastRatio(p, '#000000'));
    const [pale, ink] = [all[0], all[all.length - 1]];
    const darkPaper = contrastRatio(bg, '#000000') < contrastRatio(bg, '#ffffff');
    const pool = fgColors.filter((color) => contrastRatio(color, pale) >= 1.25 && contrastRatio(color, ink) >= 1.25);
    const single = pool.length < 2;
    const evening = darkPaper || scene[0] < 0.6;
    const base = pool.length > 0 ? pool : [lerpColor(ink, pale, 0.45)];
    const blue = nearestHue(base, 225);
    const sky = darkPaper ? lerpColor(bg, blue, single ? 0.04 : 0.12) : evening ? lerpColor(ink, blue, single ? 0 : 0.42) : bg;
    const seenOnSky = base.filter((color) => contrastRatio(color, sky) >= 1.7);
    const tints = [lerpColor(base[0], pale, evening ? 0.5 : 0.25), lerpColor(base[0], evening ? pale : ink, 0.2)];
    const colors = single ? tints : seenOnSky.length > 1 ? seenOnSky : [...seenOnSky, ...tints];
    const chroma = (color: string) => Math.max(...hexToRgb(color)) - Math.min(...hexToRgb(color));
    const strong = [...colors].sort((p, q) => chroma(q) - chroma(p));
    const warm = nearestHue(colors, 45);
    const lamp = evening ? lerpColor(warm, pale, 0.45) : warm;
    const edge = evening ? lerpColor(pale, ink, 0.15) : ink;
    const steel = evening ? pale : contrastingColor(sky, [ink, ...colors], 4);
    const fair: FairTones = { pale, ink, sky, lamp, colors, line: edge };
    const skins = hasWarmth([bg, ...fgColors]) ? ['#f2c8a2', '#d79a6b', '#9a6241'] : [lerpColor(pale, base[0], 0.15)];
    const fade = (color: string, amount: number) => lerpColor(sky, color, amount);

    // ── Rows of the fair ──
    const HERO = 0.62 * wheelSize;
    const lift = HERO + 0.13;
    const slab = 0.2;
    const row = lift + HERO + 0.1 + slab;
    const GROUND = 0.42;
    const [halfW, halfH] = [width / 2 / unit, height / 2 / unit];
    const side = scene[1] < 0.5 ? -1 : 1;

    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, width, height);
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const across = (pitch: number, reach: number, draw: (i: number) => void) => {
      for (let i = Math.floor((-halfW - reach) / pitch); i <= Math.ceil((halfW + reach) / pitch); i++) draw(i);
    };

    const bulb = (x: number, y: number, r: number, color: string, glow: boolean) => {
      const size = Math.max(r, px * 0.8);
      if (glow && size > px * 2.4) disc(ctx, withAlpha(color, 0.22), x, y, size * 2.1);
      disc(ctx, color, x, y, size);
      if (size > px * 4) disc(ctx, withAlpha(pale, 0.75), x - size * 0.28, y - size * 0.3, size * 0.32);
    };

    const drawWheel = (x: number, y: number, R: number, count: number, foot: number, turn: number, own: readonly number[], paint: WheelPaint, detail: number, cabinPaints: readonly CabinPaint[]) => {
      const { rim, spoke, accent, lights, glow, halo } = paint;
      const thin = (w: number) => Math.max(w, px * 0.8);
      const spot = (angle: number, r: number): Dot => [x + Math.cos(angle) * r, y + Math.sin(angle) * r];
      const step = TAU / count;
      const inner = R * 0.9;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      // The stand.
      const spread = R * 0.52;
      for (const way of [-1, 1]) line(ctx, halo, R * 0.095, [[x, y], [x + way * spread, foot]]);
      for (const way of [-1, 1]) line(ctx, lerpColor(rim, ink, 0.16), R * 0.052, [[x, y], [x + way * spread, foot]]);
      const beam = (t: number) => strokes(ctx, lerpColor(rim, ink, 0.16), R * 0.024, [[[x - spread * t, mix(y, foot, t)], [x + spread * t, mix(y, foot, t)]]]);
      beam(0.62);
      beam(0.84);
      // Spokes, in pairs that meet at the rim.
      const pairs: [Dot, Dot][] = [];
      for (let i = 0; i < count; i++) for (const way of [-1, 1]) pairs.push([spot(turn + i * step + way * step * 0.5, R * 0.13), spot(turn + i * step, inner)]);
      strokes(ctx, spoke, thin(R * 0.0085), pairs);
      ring(ctx, spoke, thin(R * 0.013), x, y, R * 0.5);
      if (detail > 1) ring(ctx, spoke, thin(R * 0.009), x, y, R * 0.54);
      // Two rims with a lattice between them.
      const web = count * 4;
      const zigzag = Array.from({ length: web + 1 }, (_, i) => spot(turn + (i / web) * TAU, i % 2 ? R : inner));
      line(ctx, rim, thin(R * 0.0085), zigzag);
      ring(ctx, halo, R * 0.05, x, y, R);
      ring(ctx, rim, thin(R * 0.032), x, y, R);
      ring(ctx, rim, thin(R * 0.016), x, y, inner);
      // Light bulbs: they swell and shrink along the rim.
      const beads = Math.max(count * 2, Math.round((TAU * R) / Math.max(0.066 * (R / 0.62) ** 0.5, px * 6) / count) * count);
      const waves = 2 + Math.floor(own[0] * 3);
      const swell = (angle: number) => mix(0.42, 1.3, 0.5 + 0.5 * Math.cos(angle * waves + own[1] * TAU));
      const big = R ** 0.7 * 0.0225 * bulbs;
      for (let i = 0; i < beads; i++) {
        const angle = turn + (i / beads) * TAU;
        bulb(...spot(angle, R), big * swell(angle), lights[i % lights.length], glow);
      }
      const alongSpoke = detail > 1 ? 7 : 4;
      for (let i = 0; i < count; i++) {
        for (let q = 1; q <= alongSpoke; q++) {
          const [from, to] = pairs[i * 2 + 1];
          const t = mix(0.24, 0.93, (q - 0.5) / alongSpoke);
          bulb(mix(from[0], to[0], t), mix(from[1], to[1], t), big * mix(0.34, 0.8, q / alongSpoke), lights[(i + q) % lights.length], false);
        }
      }
      // The hub is a flower of lights.
      disc(ctx, halo, x, y, R * 0.185);
      for (let i = 0; i < count; i++) {
        const [cx, cy] = spot(turn + i * step, R * 0.135);
        disc(ctx, i % 2 ? accent : lights[0], cx, cy, Math.min(R * 0.045, (R * 0.42) / count));
      }
      disc(ctx, rim, x, y, R * 0.105);
      disc(ctx, accent, x, y, R * 0.075);
      disc(ctx, lights[0], x, y, R * 0.034);
      // Cabins hang straight down, whatever the angle of the wheel.
      const size = Math.min(R * 0.27, step * R * 0.66);
      for (let i = 0; i < count; i++) {
        const [cx, cy] = spot(turn + i * step, R);
        if (Math.abs(cx) > halfW + size) continue;
        ctx.save();
        ctx.translate(cx, cy);
        ctx.scale(size, size);
        drawCabin(ctx, Math.floor(own[2] * 3), cabinPaints[i % cabinPaints.length], rolls(place(9, Math.round(own[3] * 9999), i), 4), Math.max(0.055, (px * 1.2) / size));
        ctx.restore();
        disc(ctx, rim, cx, cy, size * 0.085);
        disc(ctx, lights[0], cx, cy, size * 0.04);
      }
    };

    for (let r = Math.floor((-halfH - GROUND - slab) / row); r <= Math.ceil((halfH - GROUND + row) / row); r++) {
      const ground = GROUND + r * row;
      const roof = ground - lift - HERO - 0.1;
      if (roof > halfH || ground + slab + 0.06 < -halfH) continue;

      const pitch = 2.7 * wheelSize ** 0.6;
      const heroes: { x: number; mine: number[] }[] = [];
      across(pitch, 1.9, (i) => {
        const mine = rolls(place(4, r, i), 24);
        const lead = r === 0 ? side * mix(0.2, 0.42, mine[0]) : side * 0.3 + (r % 2 ? pitch / 2 : 0) + (mine[0] - 0.5) * 0.5;
        heroes.push({ x: i * pitch + lead, mine });
      });

      // Stars and fireworks.
      across(0.115, 0.1, (i) => {
        for (let q = 0; q < 9; q++) {
          const mine = rolls(place(1, r, i, q), 4);
          if (mine[0] > 0.34) continue;
          const [x, y] = [(i + mine[1]) * 0.115, mix(roof, ground - 0.25, (q + mine[2]) / 9)];
          const s = mix(0.004, 0.017, mine[3] ** 2.4);
          const color = fade(evening ? pale : warm, evening ? 0.75 : 0.6);
          if (mine[3] < 0.62 || s * unit < 3) disc(ctx, color, x, y, Math.max(s * 0.7, px * 0.7));
          else poly(ctx, color, Array.from({ length: 8 }, (_, n): Dot => [x + Math.cos((n / 8) * TAU) * s * (n % 2 ? 0.36 : 1.25), y + Math.sin((n / 8) * TAU) * s * (n % 2 ? 0.36 : 1.25)]));
        }
      });
      across(0.66, 0.3, (i) => {
        for (let q = 0; q < 2; q++) {
          const mine = rolls(place(2, r, i, q), 8);
          if (mine[0] < 0.22) continue;
          const [x, y] = [(i + 0.15 + mine[1] * 0.7) * 0.66, mix(roof + 0.12, ground - 0.5, (q + mine[2]) / 2)];
          const burst = mix(0.1, 0.24, mine[3]);
          if (heroes.some((hero) => Math.hypot(x - hero.x, y - ground + lift) < HERO * 1.05 + burst * 0.3)) continue;
          const color = pick(strong, mine[4]);
          const second = pick(withoutColor(colors, color), mine[5]);
          const rays = 10 + 2 * Math.floor(mine[6] * 4);
          ctx.lineCap = 'round';
          const long: [Dot, Dot][] = [];
          for (let n = 0; n < rays; n++) {
            const angle = ((n + mine[7]) / rays) * TAU;
            const at = (d: number): Dot => [x + Math.cos(angle) * burst * d, y + Math.sin(angle) * burst * d];
            long.push(n % 2 ? [at(0.42), at(0.66)] : [at(0.34), at(0.84)]);
            const [tx, ty] = at(n % 2 ? 0.8 : 1);
            disc(ctx, fade(n % 2 ? second : color, 0.82), tx, ty, Math.max(px * 0.8, burst * (n % 2 ? 0.035 : 0.05)));
          }
          strokes(ctx, fade(color, 0.72), Math.max(px * 0.8, burst * 0.034), long);
          for (let n = 0; n < 6; n++) disc(ctx, fade(second, 0.8), x + Math.cos((n / 6) * TAU) * burst * 0.2, y + Math.sin((n / 6) * TAU) * burst * 0.2, Math.max(px * 0.7, burst * 0.03));
        }
      });

      // Far tents as quiet shapes.
      across(0.3, 0.2, (i) => {
        const mine = rolls(place(3, r, i), 4);
        const [x, s] = [(i + mine[0]) * 0.3, mix(0.16, 0.3, mine[1])];
        const color = fade(blue, evening ? 0.34 : 0.22);
        poly(ctx, color, [[x - s * 0.5, ground], [x - s * 0.5, ground - s * 0.62], [x - s * 0.6, ground - s * 0.62], [x, ground - s * 1.3], [x + s * 0.6, ground - s * 0.62], [x + s * 0.5, ground - s * 0.62], [x + s * 0.5, ground]]);
      });

      const cabinSet = (seed: readonly number[], soft: number): CabinPaint[] => {
        const from = Math.floor(seed[4] * strong.length);
        return strong.map((_, n) => {
          const body = strong[(from + n) % strong.length];
          const roofColor = strong[(from + n + 1) % strong.length];
          return {
            body: fade(body, soft),
            trim: fade(contrastingColor(body, [pale, ink], 1.5), soft),
            roof: fade(single ? contrastingColor(body, [pale, ink], 1.3) : roofColor, soft),
            halo: sky,
            line: fade(evening ? ink : ink, soft),
            window: fade(evening ? lerpColor(lamp, pale, 0.4) : lerpColor(pale, blue, 0.2), soft),
            people: skins,
          };
        });
      };
      const lightsOf = (roll: number) => (single ? [lamp, evening ? pale : ink] : [lamp, evening ? pale : pick(withoutColor(strong, warm), roll), pick(withoutColor(strong, warm), 1 - roll)]);

      // One huge wheel, with smaller ones on its sides.
      for (const { x, mine } of heroes) {
        for (const way of [-1, 1] as const) {
          const small = mine.slice(way < 0 ? 8 : 16);
          if (way === side && small[0] < 0.35) continue;
          const R = mix(0.24, 0.33, small[1]) * wheelSize ** 0.5;
          const sx = x + way * (HERO + R * 1.05 + mix(-0.02, 0.12, small[2]));
          if (Math.abs(sx) > halfW + R * 1.4) continue;
          const rim = pick(withoutColor(strong, warm), small[3]);
          drawWheel(sx, ground - R * 1.32, R, Math.max(6, Math.round(cabins * 0.66)), ground + 0.01, small[4] * TAU, small.slice(1), { rim: single ? steel : rim, spoke: fade(edge, 0.62), accent: warm, lights: lightsOf(small[5]), glow: evening, halo: sky }, 1, cabinSet(small.slice(1), 1));
        }
        if (Math.abs(x) > halfW + HERO * 1.3) continue;
        const rim = pick(withoutColor(strong, warm), mine[1]);
        drawWheel(x, ground - lift, HERO, cabins, ground + 0.01, mine[2] * TAU, mine.slice(3), { rim: single ? steel : rim, spoke: fade(edge, 0.7), accent: single ? sky : contrastingColor(rim, [warm, ...strong], 1.3), lights: lightsOf(mine[3]), glow: evening, halo: sky }, 2, cabinSet(mine.slice(3), 1));
      }

      // Tents, stalls and roundabouts.
      across(0.47, 0.3, (i) => {
        const mine = rolls(place(5, r, i), 10);
        const x = (i + 0.5 + (mine[0] - 0.5) * 0.34) * 0.47;
        const color = pick(strong, mine[1]);
        const second = contrastingColor(color, [pale, ink], 1.6);
        const size = mine[2] < 0.42 ? mix(0.27, 0.38, mine[3]) : mine[2] < 0.72 ? 0.2 : 0.33;
        const halo = Math.max(0.03, (px * 1.2) / size);
        ctx.save();
        ctx.translate(x, ground);
        ctx.scale(size, size);
        if (mine[2] < 0.42) drawTent(ctx, color, second, fair, mix(0.74, 0.98, mine[4]), mine[5], halo);
        else if (mine[2] < 0.72) drawStall(ctx, color, second, fair, mine.slice(5), halo);
        else drawRoundabout(ctx, color, second, fair, mine.slice(4), halo);
        ctx.restore();
      });

      // The ground, with a string of flags along its lower edge.
      const turf = evening ? lerpColor(sky, nearestHue(colors, 135), single ? 0.2 : 0.34) : lerpColor(sky, nearestHue(colors, 135), 0.5);
      const [x0, x1] = [-halfW - 0.05, halfW + 0.05];
      ctx.fillStyle = turf;
      ctx.fillRect(x0, ground - 0.004, x1 - x0, slab);
      ctx.fillStyle = lerpColor(turf, evening ? pale : ink, 0.18);
      ctx.fillRect(x0, ground - 0.004, x1 - x0, 0.012);
      ctx.fillStyle = lerpColor(turf, pale, evening ? 0.2 : 0.5);
      ctx.fillRect(x0, ground + 0.055, x1 - x0, 0.075);
      across(0.07, 0.1, (i) => {
        const color = strong[((i % strong.length) + strong.length) % strong.length];
        poly(ctx, i % 2 ? color : contrastingColor(sky, [pale, lamp, ink], 1.3), [[i * 0.07 + 0.002, ground + slab], [i * 0.07 + 0.068, ground + slab], [i * 0.07 + 0.035, ground + slab + 0.052]]);
      });
      ctx.fillStyle = edge;
      ctx.fillRect(x0, ground + slab - 0.006, x1 - x0, 0.01);

      // Visitors, some with a balloon.
      if (0.09 * unit > 7) {
        across(0.105, 0.1, (i) => {
          const mine = rolls(place(6, r, i), 10);
          if (mine[0] > 0.62) return;
          const s = mix(0.072, 0.098, mine[2]);
          ctx.save();
          ctx.translate((i + mine[1]) * 0.105, ground + mix(0.075, 0.125, mine[3]));
          ctx.scale(s * (mine[4] < 0.5 ? -1 : 1), s);
          const coat = contrastingColor(turf, [pick(strong, mine[5]), pale, ink], 1.5);
          drawVisitor(ctx, coat, pick(skins, mine[6]), evening ? lerpColor(ink, blue, 0.2) : ink, ink, mine[7] < 0.24 ? pick(strong, mine[8]) : null, (mine[9] - 0.5) * 0.2);
          ctx.restore();
        });
      }

      // Garlands of light from pole to pole.
      const post = 0.94;
      across(post, 0.6, (i) => {
        const [mine, next] = [rolls(place(7, r, i), 2), rolls(place(7, r, i + 1), 2)];
        const [xa, xb] = [(i + (mine[0] - 0.5) * 0.3) * post, (i + 1 + (next[0] - 0.5) * 0.3) * post];
        const [ya, yb] = [ground - mix(0.42, 0.5, mine[1]), ground - mix(0.42, 0.5, next[1])];
        const sag = (t: number): Dot => [mix(xa, xb, t), mix(ya, yb, t) + 0.13 * 4 * t * (1 - t)];
        line(ctx, sky, 0.026, [[xa, ground + 0.03], [xa, ya]]);
        line(ctx, edge, Math.max(px, 0.0115), [[xa, ground + 0.03], [xa, ya]]);
        disc(ctx, lamp, xa, ya - 0.008, 0.015);
        line(ctx, edge, Math.max(px * 0.8, 0.0042), Array.from({ length: 17 }, (_, n) => sag(n / 16)));
        const beads = Math.max(6, Math.round((xb - xa) / Math.max(0.07, px * 6)));
        for (let n = 1; n < beads; n++) {
          const [bx, by] = sag(n / beads);
          bulb(bx, by + 0.009, 0.0125 * bulbs * mix(0.75, 1.2, 0.5 + 0.5 * Math.cos((n / beads) * TAU)), n % 2 ? lamp : strong[(n + i + 99) % strong.length], evening);
        }
      });
    }
    ctx.restore();
  },
};
