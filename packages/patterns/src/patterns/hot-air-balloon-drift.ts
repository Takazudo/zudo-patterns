import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  contrastRatio,
  getParam,
  getStaticParamKeys,
  lerpColor,
  randomizeDefaults,
  withAlpha,
} from '@takazudo/zudo-patterns-sdk';
import {
  contrastingColor,
  enterVisibleFrame,
  forkPlaces,
  hasWarmth,
  nearestHue,
  tossLayout,
  withoutColor,
  type Rand,
} from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'balloonSize', label: 'Balloon Size', min: 0.75, max: 1.4, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'balloonCount', label: 'Balloon Count', min: 0.4, max: 1, step: 0.05, defaultValue: 0.75 },
  { type: 'slider', key: 'terrain', label: 'Hill Height', min: 0.2, max: 1, step: 0.05, defaultValue: 0.55 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
/** Gores all the way round an envelope; half of them face the viewer. */
const GORES = 16;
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
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.beginPath();
  points.forEach(([x, y]) => ctx.lineTo(x, y));
  ctx.stroke();
}

function disc(ctx: Ctx, color: string, x: number, y: number, rx: number, ry = rx) {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.ellipse(x, y, rx, ry, 0, 0, TAU);
  ctx.fill();
}

// ── Envelope ────────────────────────────────────────────────────────────────

const SHOULDER = 2.16;
const MOUTH = { r: 0.2, y: 1.44 };

/** Half width and height of the envelope at `t`, from the crown (0) to the mouth (1). The widest place is 1. */
function profile(t: number): Dot {
  const round = 0.68;
  if (t <= round) {
    const a = (t / round) * SHOULDER;
    return [Math.sin(a), -Math.cos(a)];
  }
  const s = (t - round) / (1 - round);
  const [x0, y0] = [Math.sin(SHOULDER), -Math.cos(SHOULDER)];
  const [cx, cy] = [x0 + Math.cos(SHOULDER) * 0.52, y0 + Math.sin(SHOULDER) * 0.52];
  const inv = 1 - s;
  return [
    inv * inv * x0 + 2 * inv * s * cx + s * s * MOUTH.r,
    inv * inv * y0 + 2 * inv * s * cy + s * s * MOUTH.y,
  ];
}

/** A place on the fabric: `t` runs down, `lon` runs round, 0 facing the viewer, who looks up a little. */
function onFabric(t: number, lon: number): Dot {
  const [r, y] = profile(t);
  const seen = Math.max(-Math.PI / 2, Math.min(Math.PI / 2, lon));
  return [r * Math.sin(seen), y - 0.13 * r * Math.cos(seen)];
}

/** A patch of fabric between two meridians. The top and bottom edges may slant and the meridians may twist. */
function patch(ctx: Ctx, color: string, lon: Dot, left: Dot, right: Dot, twist = 0) {
  if (Math.min(lon[0], lon[1]) + Math.min(0, twist) > Math.PI / 2 || Math.max(lon[0], lon[1]) + Math.max(0, twist) < -Math.PI / 2) return;
  const points: Dot[] = [];
  const steps = Math.max(2, Math.ceil(Math.max(left[1] - left[0], right[1] - right[0]) * 22));
  for (let i = 0; i <= steps; i++) {
    const t = mix(left[0], left[1], i / steps);
    points.push(onFabric(t, lon[0] + twist * t));
  }
  for (let i = 1; i < 4; i++) {
    const t = mix(left[1], right[1], i / 4);
    points.push(onFabric(t, mix(lon[0], lon[1], i / 4) + twist * t));
  }
  for (let i = steps; i >= 0; i--) {
    const t = mix(right[0], right[1], i / steps);
    points.push(onFabric(t, lon[1] + twist * t));
  }
  for (let i = 3; i > 0; i--) {
    const t = mix(left[0], right[0], i / 4);
    points.push(onFabric(t, mix(lon[0], lon[1], i / 4) + twist * t));
  }
  poly(ctx, color, points);
}

function traceEnvelope(ctx: Ctx) {
  ctx.beginPath();
  for (let i = 0; i <= 40; i++) ctx.lineTo(...onFabric(i / 40, -Math.PI / 2));
  for (let i = 40; i >= 0; i--) ctx.lineTo(...onFabric(i / 40, Math.PI / 2));
  ctx.closePath();
}

interface Paint {
  /** Fabric colours. Neighbours in the list stand out from each other. */
  a: string;
  b: string;
  c: string;
  skirt: string;
  line: string;
  shade: string;
  halo: string;
  flame: string;
  glow: string;
  wicker: string;
  weave: string;
  rope: string;
  skins: readonly string[];
  hairs: readonly string[];
  shirts: readonly string[];
}

const DESIGNS = 9;

function drawFabric(ctx: Ctx, design: number, turn: number, paint: Paint) {
  const { a, b, c } = paint;
  const step = TAU / GORES;
  const first = -Math.ceil(GORES / 4) - 1;
  const gores = Array.from({ length: GORES / 2 + 3 }, (_, i) => first + i);
  const lon = (k: number): Dot => [(k + turn) * step, (k + 1 + turn) * step];
  const odd = (k: number) => ((k % 2) + 2) % 2;
  const every = (t0: number, t1: number, color: (k: number) => string) =>
    gores.forEach((k) => patch(ctx, color(k), lon(k), [t0, t1], [t0, t1]));
  /** A zigzag band: its edge jumps between two heights at every seam. */
  const zigzag = (t: number, swing: number, thick: number, color: string) =>
    gores.forEach((k) => {
      const [from, to] = odd(k) ? [t - swing, t + swing] : [t + swing, t - swing];
      patch(ctx, color, lon(k), [from, from + thick], [to, to + thick]);
    });

  ctx.fillStyle = a;
  ctx.fillRect(-1.2, -1.3, 2.4, 3);
  if (design === 0) {
    every(0, 1, (k) => (odd(k) ? b : a));
    every(0.44, 0.52, () => c);
  } else if (design === 1) {
    const [top, bottom, rows] = [0.13, 0.79, 6];
    for (let i = 0; i < rows; i++) {
      every(mix(top, bottom, i / rows), mix(top, bottom, (i + 1) / rows), (k) => (odd(k + i) ? b : a));
    }
    every(0.79, 0.84, () => c);
    every(0.1, 0.14, () => c);
  } else if (design === 2) {
    zigzag(0.18, 0.045, 0.1, b);
    zigzag(0.34, 0.045, 0.1, c);
    zigzag(0.5, 0.045, 0.1, b);
    every(0.8, 1, () => b);
  } else if (design === 3) {
    const colors = [a, b, c, b];
    gores.concat(gores.map((k) => k + gores.length)).concat(gores.map((k) => k - gores.length)).forEach((k) =>
      patch(ctx, colors[((k % 4) + 4) % 4], lon(k), [0, 1], [0, 1], 1.9),
    );
  } else if (design === 4) {
    [[0, 0.16, c], [0.16, 0.3, b], [0.3, 0.42, a], [0.42, 0.54, c], [0.54, 0.66, b], [0.66, 1, a]].forEach(([from, to, color]) =>
      every(from as number, to as number, () => color as string),
    );
  } else if (design === 5) {
    // A belt of diamonds between two plain halves.
    every(0.24, 0.6, () => b);
    gores.forEach((k) => {
      const [l0, l1] = lon(k);
      const mid = (l0 + l1) / 2;
      patch(ctx, c, [l0, mid], [0.42, 0.42], [0.28, 0.56]);
      patch(ctx, c, [mid, l1], [0.28, 0.56], [0.42, 0.42]);
    });
    every(0.215, 0.24, () => c);
    every(0.6, 0.625, () => c);
  } else if (design === 6) {
    // Scallops hang from the crown, stripes rise from the mouth.
    every(0, 0.34, () => b);
    gores.forEach((k) => {
      const [l0, l1] = lon(k);
      const mid = (l0 + l1) / 2;
      patch(ctx, b, [l0, mid], [0.33, 0.36], [0.33, 0.45]);
      patch(ctx, b, [mid, l1], [0.33, 0.45], [0.33, 0.36]);
    });
    every(0.62, 1, (k) => (odd(k) ? c : a));
  } else if (design === 7) {
    // Harlequin: steps climb round the envelope.
    const rows = 8;
    for (let i = 0; i < rows; i++) every(0.06 + i * 0.1, 0.16 + i * 0.1, (k) => [a, b, c][(((k + i) % 3) + 3) % 3]);
    every(0, 0.06, () => c);
    every(0.86, 1, () => b);
  } else {
    // A big sun faces the viewer.
    every(0.64, 0.7, () => b);
    every(0.74, 1, () => c);
    const [x, y] = [0, -0.2];
    ctx.fillStyle = b;
    ctx.beginPath();
    for (let i = 0; i < 24; i++) {
      const reach = i % 2 ? 0.45 : 0.66;
      const angle = (i / 24) * TAU + turn;
      ctx.lineTo(x + Math.cos(angle) * reach, y + Math.sin(angle) * reach);
    }
    ctx.closePath();
    ctx.fill();
    disc(ctx, a, x, y, 0.4);
    disc(ctx, c, x, y, 0.3);
  }
  // Seams.
  ctx.strokeStyle = paint.line;
  ctx.lineWidth = 0.014;
  ctx.beginPath();
  for (const k of gores) {
    if (design === 3 || Math.abs(lon(k)[0]) > 1.5) continue;
    for (let i = 0; i <= 18; i++) {
      const [x, y] = onFabric(i / 18, lon(k)[0]);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
  }
  ctx.stroke();
}

// ── Basket ──────────────────────────────────────────────────────────────────

const RIM = 2.12;
const FLOOR = 2.47;

function drawPassenger(ctx: Ctx, x: number, paint: Paint, own: readonly number[]) {
  const [skinRoll, hairRoll, shirtRoll, wave, hat, tall] = own;
  const skin = pick(paint.skins, skinRoll);
  const hair = contrastingColor(skin, [pick(paint.hairs, hairRoll), ...paint.hairs], 1.5);
  const shirt = contrastingColor(paint.wicker, [pick(paint.shirts, shirtRoll), ...paint.shirts], 1.25);
  const top = RIM - 0.13 - tall * 0.04;
  const side = x < 0 ? -1 : 1;
  if (wave > 0.45) {
    line(ctx, shirt, 0.05, [[x + side * 0.03, top + 0.06], [x + side * 0.12, top - 0.02]]);
    line(ctx, skin, 0.036, [[x + side * 0.12, top - 0.02], [x + side * 0.14, top - 0.13]]);
  }
  ctx.fillStyle = shirt;
  ctx.beginPath();
  ctx.roundRect(x - 0.068, top, 0.136, 0.3, [0.06, 0.06, 0, 0]);
  ctx.fill();
  disc(ctx, skin, x, top - 0.055, 0.056, 0.062);
  ctx.fillStyle = hair;
  ctx.beginPath();
  ctx.ellipse(x, top - 0.07, 0.062, 0.058, 0, Math.PI, TAU);
  ctx.fill();
  if (hat > 0.55) {
    ctx.fillStyle = shirt;
    ctx.beginPath();
    ctx.ellipse(x, top - 0.085, 0.056, 0.055, 0, Math.PI, TAU);
    ctx.fill();
    line(ctx, shirt, 0.02, [[x - 0.08, top - 0.085], [x + 0.08, top - 0.085]]);
  }
}

function drawBasket(ctx: Ctx, paint: Paint, people: number, own: readonly number[], detail: boolean) {
  const { rope, wicker, weave } = paint;
  for (const [x, foot] of [[-1, -1], [1, 1], [-0.4, -0.45], [0.4, 0.45]]) {
    line(ctx, rope, 0.017, [[x * 0.18, MOUTH.y + 0.1], [foot * 0.225, RIM]]);
  }
  // Burner and flame.
  line(ctx, rope, 0.035, [[-0.11, 1.795], [0.11, 1.795]]);
  const flame = (size: number, color: string) => {
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.moveTo(-0.085 * size, 1.775);
    ctx.bezierCurveTo(-0.15 * size, 1.66, -0.03 * size, 1.6, 0.012, 1.775 - 0.36 * size);
    ctx.bezierCurveTo(0.03 * size, 1.62, 0.15 * size, 1.66, 0.085 * size, 1.775);
    ctx.closePath();
    ctx.fill();
  };
  flame(1.12, paint.flame);
  flame(0.62, paint.glow);
  // Skirt.
  poly(ctx, paint.skirt, [[-MOUTH.r - 0.012, MOUTH.y - 0.03], [MOUTH.r + 0.012, MOUTH.y - 0.03], [0.165, MOUTH.y + 0.12], [-0.165, MOUTH.y + 0.12]]);

  if (detail) {
    const spots = people === 1 ? [0.02] : people === 2 ? [-0.095, 0.095] : [-0.145, 0, 0.145];
    spots.forEach((x, i) => drawPassenger(ctx, x, paint, own.slice(i * 6, i * 6 + 6)));
  } else {
    disc(ctx, paint.skins[0], -0.09, RIM - 0.07, 0.062);
    disc(ctx, paint.skins[0], 0.09, RIM - 0.07, 0.062);
  }
  ctx.fillStyle = wicker;
  ctx.beginPath();
  ctx.moveTo(-0.25, RIM);
  ctx.lineTo(0.25, RIM);
  ctx.lineTo(0.215, FLOOR - 0.05);
  ctx.quadraticCurveTo(0.21, FLOOR, 0.16, FLOOR);
  ctx.lineTo(-0.16, FLOOR);
  ctx.quadraticCurveTo(-0.21, FLOOR, -0.215, FLOOR - 0.05);
  ctx.closePath();
  ctx.fill();
  if (detail) {
    for (let row = 0; row < 3; row++) {
      for (let i = 0; i < 4; i++) {
        const x = -0.16 + i * 0.1 + (row % 2) * 0.045 - 0.012;
        line(ctx, weave, 0.016, [[x, RIM + 0.1 + row * 0.08], [x + 0.04, RIM + 0.1 + row * 0.08]]);
      }
    }
  }
  line(ctx, weave, 0.045, [[-0.25, RIM + 0.012], [0.25, RIM + 0.012]]);
}

/** One balloon. The origin is the middle of its envelope and `r` is half its width. */
function drawBalloon(ctx: Ctx, x: number, y: number, r: number, lean: number, paint: Paint, random: Rand) {
  const [design, turn, crew] = rolls(random, 3);
  const own = rolls(random, 18);
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(lean);
  ctx.scale(r, r);
  ctx.lineJoin = 'round';
  traceEnvelope(ctx);
  ctx.strokeStyle = paint.halo;
  ctx.lineWidth = Math.max(0.07, 1.6 / r);
  ctx.stroke();
  drawBasket(ctx, paint, 1 + Math.floor(crew * 3), own, r > 24);
  ctx.save();
  traceEnvelope(ctx);
  ctx.clip();
  drawFabric(ctx, Math.floor(design * DESIGNS), turn, paint);
  // The side away from the light.
  ctx.fillStyle = paint.shade;
  ctx.beginPath();
  ctx.moveTo(0.2, -1.2);
  ctx.bezierCurveTo(1.0, -0.8, 0.95, 0.5, 0.02, 1.6);
  ctx.lineTo(1.4, 1.6);
  ctx.lineTo(1.4, -1.2);
  ctx.closePath();
  ctx.fill();
  ctx.restore();
  if ([paint.a, paint.b, paint.c].includes(paint.halo)) {
    traceEnvelope(ctx);
    ctx.strokeStyle = [paint.a, paint.b, paint.c].find((color) => color !== paint.halo) ?? paint.rope;
    ctx.lineWidth = Math.max(0.03, 1.1 / r);
    ctx.stroke();
  }
  ctx.restore();
}

// ── Land and sky ────────────────────────────────────────────────────────────

function drawCloud(ctx: Ctx, x: number, y: number, size: number, color: string, own: readonly number[]) {
  ctx.fillStyle = color;
  const thick = size * 0.15;
  const bars = [
    [0, 1, 0],
    [mix(-0.25, 0.1, own[0]), mix(0.45, 0.65, own[1]), -1],
    [mix(-0.1, 0.35, own[2]), mix(0.35, 0.6, own[3]), 1],
  ];
  for (const [shift, half, row] of bars) {
    ctx.beginPath();
    ctx.roundRect(x + (shift - half) * size, y + row * thick * 0.92 - thick / 2, half * 2 * size, thick, thick / 2);
    ctx.fill();
  }
}

function drawTree(ctx: Ctx, x: number, y: number, size: number, tall: boolean, color: string, trunk: string) {
  line(ctx, trunk, size * 0.12, [[x, y + size * 0.1], [x, y - size * 0.5]]);
  if (tall) disc(ctx, color, x, y - size * 0.85, size * 0.26, size * 0.62);
  else disc(ctx, color, x, y - size * 0.68, size * 0.42, size * 0.44);
}

function drawHouse(ctx: Ctx, x: number, y: number, size: number, wall: string, roof: string, door: string) {
  ctx.fillStyle = wall;
  ctx.fillRect(x - size * 0.5, y - size * 0.55, size, size * 0.7);
  poly(ctx, roof, [[x - size * 0.64, y - size * 0.5], [x - size * 0.34, y - size], [x + size * 0.34, y - size], [x + size * 0.64, y - size * 0.5]]);
  ctx.fillStyle = door;
  ctx.fillRect(x - size * 0.3, y - size * 0.32, size * 0.18, size * 0.2);
  ctx.fillRect(x + size * 0.1, y - size * 0.32, size * 0.2, size * 0.47);
}

// scheme-mode: semantic — envelopes and hills in foreground colours, far things as tints on bg
export const hotAirBalloonDrift: PatternGenerator = {
  name: 'hot-air-balloon-drift',
  displayName: 'Hot-Air Balloon Drift',
  description:
    'Striped, chequered and zigzag hot-air balloons float at many heights over soft hills, with passengers in wicker baskets, burner flames and thin clouds. Travel, sky, festival, adventure.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const balloonSize = getParam(options, paramDefs, 'balloonSize');
    const balloonCount = getParam(options, paramDefs, 'balloonCount');
    const terrain = getParam(options, paramDefs, 'terrain');
    const granularity = getParam(options, paramDefs, 'granularity');
    const { width, height } = enterVisibleFrame(ctx, options);

    const short = Math.min(width, height);
    const place = forkPlaces(rand);
    const scene = rolls(place(0), 8);
    const visible = fgColors.filter((color) => contrastRatio(color, bg) >= 1.35);
    const pool = visible.length > 0 ? visible : fgColors;
    const byLight = [bg, ...fgColors].sort((p, q) => contrastRatio(q, '#000000') - contrastRatio(p, '#000000'));
    const [pale, ink] = [byLight[0], byLight[byLight.length - 1]];
    const strong = pool.reduce((best, color) => (contrastRatio(color, bg) > contrastRatio(best, bg) ? color : best));
    const natural = hasWarmth([bg, ...fgColors]);
    const skins = natural ? ['#f3c9a5', '#d99a6c', '#a5673f', '#6f4327'] : [lerpColor(bg, strong, 0.42), lerpColor(bg, strong, 0.62)];
    const hairs = natural ? [ink, '#5a3420', '#c98a3c', pale] : [strong, lerpColor(strong, bg, 0.15), bg];

    // ── Sky ──
    const land = height * mix(0.1, 0.36, terrain);
    const horizon = height - land;
    const sunSide = scene[0] < 0.5 ? -1 : 1;
    const sunR = short * mix(0.15, 0.22, scene[1]);
    disc(ctx, lerpColor(bg, nearestHue(pool, 42), 0.3), width / 2 + sunSide * width * mix(-0.02, 0.24, scene[2]), horizon - sunR * mix(0.1, 0.9, scene[3]), sunR);
    const cloudTone = lerpColor(bg, nearestHue(pool, 215), 0.14);
    const clouds = tossLayout(rand, {
      width,
      height,
      granularity: Math.min(granularity, 3),
      gap: 0.05,
      tiers: [{ radius: 0.16, jitter: 0.35, fill: 0.55 }, { radius: 0.07, jitter: 0.3, fill: 0.25 }],
    });
    for (const { x, y, r, rand: random } of clouds) if (y < horizon + r * 0.3) drawCloud(ctx, x, y, r * 1.05, cloudTone, rolls(random, 4));

    // ── Hills ──
    const green = nearestHue(pool, 125);
    const second = nearestHue(withoutColor(pool, green), 60);
    const layers = Math.max(3, Math.min(9, Math.round(mix(2.6, 4.4, terrain) * Math.sqrt(granularity))));
    const hillUnit = short / Math.sqrt(granularity);
    const drawHill = (i: number) => {
      const depth = (i + 1) / layers;
      const own = place(1, i);
      const [p1, p2, p3, toneRoll, decor, shift] = rolls(own, 6);
      const size = hillUnit * mix(0.45, 1, depth);
      const swell = Math.min(land * 0.34, size * 0.13);
      const base = horizon + land * (0.12 + (0.92 * i) / layers);
      const top = (x: number) => {
        const u = (x - width / 2) / size;
        return base - swell * (Math.sin(u * 2.1 + p1 * TAU) * 0.75 + Math.sin(u * 3.7 + p2 * TAU) * 0.3 + Math.sin(u * 0.9 + p3 * TAU) * 0.4);
      };
      const strength = mix(0.24, 1, depth ** 1.15);
      const tone = lerpColor(bg, toneRoll < 0.68 || pool.length === 1 ? green : second, strength);
      const step = Math.max(4, size * 0.02);
      const outline = () => {
        ctx.beginPath();
        for (let x = -step; x <= width + step; x += step) ctx.lineTo(x, top(x));
        ctx.lineTo(width + step, height + step);
        ctx.lineTo(-step, height + step);
        ctx.closePath();
      };
      const bark = lerpColor(tone, ink, 0.45);
      const leaf = contrastingColor(tone, [lerpColor(tone, ink, 0.3), lerpColor(tone, bg, 0.45)], 1.3);
      // Trees and houses stand on the crest.
      const gap = size * 0.17;
      const reach = Math.ceil(width / 2 / gap) + 1;
      const things = Array.from({ length: reach * 2 + 1 }, (_, n) => n - reach).map((n) => {
        const [jx, kind, grow, wallRoll] = rolls(place(2, i, n), 4);
        return { x: width / 2 + (n + jx * 0.7) * gap, kind, grow, wallRoll };
      });
      const scale = Math.max(size * 0.085, 5);
      if (depth > 0.3) {
        for (const { x, kind, grow, wallRoll } of things) {
          const s = scale * mix(0.7, 1.15, grow);
          if (kind < 0.1 && depth > 0.45) {
            const wall = lerpColor(bg, pale, 0.9);
            drawHouse(ctx, x, top(x), s * 0.95, contrastingColor(tone, [wall, bg, ink], 1.3), lerpColor(bg, pick(withoutColor(pool, green), wallRoll), strength), bark);
          } else if (kind < 0.52) {
            drawTree(ctx, x, top(x), s, wallRoll < 0.45, leaf, bark);
            if (grow > 0.45) drawTree(ctx, x + s * 0.62, top(x + s * 0.62), s * 0.72, wallRoll > 0.7, leaf, bark);
          }
        }
      }
      ctx.save();
      outline();
      ctx.strokeStyle = bg;
      ctx.lineWidth = Math.max(1.2, short * 0.004);
      if (pool.length === 1) ctx.stroke();
      ctx.fillStyle = tone;
      ctx.fill();
      ctx.clip();
      const mark = lerpColor(tone, contrastingColor(tone, [bg, ink], 1.6), 0.2);
      if (depth > 0.35) {
        // Ploughed fields: furrows fan out from a point beyond the crest.
        const field = size * 1.15;
        const fields = Math.ceil(width / 2 / field) + 1;
        for (let n = -fields; n <= fields; n++) {
          const [there, jx, wide] = rolls(place(3, i, n), 3);
          if (there > 0.55 + decor * 0.3) continue;
          const cx = width / 2 + (n + jx * 0.4 + shift) * field;
          const half = size * mix(0.18, 0.32, wide);
          ctx.strokeStyle = mark;
          ctx.lineWidth = Math.max(1, size * 0.008);
          ctx.lineCap = 'round';
          ctx.beginPath();
          for (let k = -4; k <= 4; k++) {
            const x0 = cx + (k / 4) * half * 0.5;
            const y0 = top(x0) + size * 0.03;
            ctx.moveTo(x0, y0);
            ctx.quadraticCurveTo(cx + (k / 4) * half * 0.8, y0 + size * 0.09, cx + (k / 4) * half * 1.5, y0 + size * 0.24);
          }
          ctx.stroke();
        }
      }
      ctx.restore();
    };
    for (let i = 0; i < layers; i++) drawHill(i);

    // ── Balloons ──
    const fire = nearestHue(pool, 12);
    const paintFor = (random: Rand, haze: number): Paint => {
      const [r1, r2, r3] = rolls(random, 3);
      const tint = (color: string) => lerpColor(bg, color, haze);
      const a = pick(pool, r1);
      const partners = withoutColor([...pool, pale, bg], a).filter((color) => contrastRatio(color, a) >= 1.35);
      const b = partners.length > 0 ? pick(partners, r2) : contrastingColor(a, [bg, pale, ink]);
      const thirds = withoutColor([...pool, pale], a).filter((color) => color !== b && contrastRatio(color, b) >= 1.35);
      const c = thirds.length > 0 ? pick(thirds, r3) : a;
      const wicker = contrastingColor(bg, [nearestHue(pool, 32), strong], 1.5);
      return {
        a: tint(a),
        b: tint(b),
        c: tint(c),
        skirt: tint(contrastingColor(bg, [c, a, b], 1.5)),
        line: withAlpha(ink, 0.18 * haze),
        shade: withAlpha(ink, 0.15 * haze),
        halo: bg,
        flame: tint(fire),
        glow: tint(pool.length > 2 ? nearestHue(withoutColor(pool, fire), 48) : lerpColor(fire, bg, 0.45)),
        wicker: tint(wicker),
        weave: tint(contrastingColor(wicker, [lerpColor(wicker, ink, 0.45), bg], 1.4)),
        rope: tint(strong),
        skins: skins.map(tint),
        hairs: hairs.map(tint),
        shirts: withoutColor(pool, wicker).concat(pale).map(tint),
      };
    };

    const heroR = Math.min((0.31 * short * balloonSize) / granularity ** 0.7, short * 0.44);
    const heroSide = scene[4] < 0.5 ? -1 : 1;
    const hero = {
      x: width / 2 + heroSide * Math.max(0, width * mix(0.24, 0.32, scene[5])),
      y: Math.min(heroR * mix(0.1, 0.42, scene[6]), height * 0.97 - heroR * FLOOR),
    };
    const free = (x: number, y: number, r: number) => {
      const dy = Math.max(0, Math.abs(y - hero.y - heroR * 0.7) - heroR * 1.15);
      return Math.hypot((x - hero.x) * 0.95, dy) > heroR * 0.92 + r * 0.78 && y + r < horizon + land * 0.42;
    };
    const balloons = tossLayout(rand, {
      width,
      height,
      granularity,
      gap: 0.012,
      tiers: [
        { radius: 0.225 * balloonSize, jitter: 0.14, fill: balloonCount },
        { radius: 0.125 * balloonSize, jitter: 0.2, fill: balloonCount },
        { radius: 0.052 * balloonSize, jitter: 0.25, fill: (balloonCount * 0.6) / Math.max(1, granularity * 0.6) },
      ],
      accept: free,
    });
    const reach = 1.78;
    for (const { x, y, r, tier, rotation, rand: random } of [...balloons].reverse()) {
      const haze = [1, 0.86, 0.5][tier];
      drawBalloon(ctx, x, y - (r / reach) * 0.68, r / reach, Math.sin(rotation) * 0.05, paintFor(random, haze), random);
    }
    // Birds drift between them.
    const birds = tossLayout(rand, { width, height, granularity, tiers: [{ radius: 0.016, jitter: 0.4, fill: 0.045 / Math.max(1, granularity * 0.6) }] });
    for (const { x, y, r, rotation } of birds) {
      if (y > horizon || !free(x, y, r) || balloons.some((other) => Math.hypot(other.x - x, other.y - y) < other.r + r)) continue;
      ctx.strokeStyle = lerpColor(bg, strong, 0.75);
      ctx.lineWidth = Math.max(1.1, r * 0.2);
      ctx.lineCap = 'round';
      const tilt = Math.sin(rotation) * 0.3;
      ctx.beginPath();
      ctx.moveTo(x - r, y - r * (0.35 + tilt));
      ctx.quadraticCurveTo(x - r * 0.45, y - r * 0.55, x, y);
      ctx.quadraticCurveTo(x + r * 0.45, y - r * 0.55, x + r, y - r * (0.35 - tilt));
      ctx.stroke();
    }
    drawBalloon(ctx, hero.x, hero.y, heroR, heroSide * -0.03, paintFor(place(4), 1), place(5));
    ctx.restore();
  },
};
