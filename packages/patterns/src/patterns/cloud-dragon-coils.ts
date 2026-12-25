import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getParam, getStaticParamKeys, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import {
  contrastingColor,
  forkPlaces,
  nearestHue,
  pictureTest,
  withoutColor,
  type Point,
  type Rand,
} from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'bodyWidth', label: 'Body Width', min: 0.8, max: 1.4, step: 0.05, defaultValue: 1.05 },
  { type: 'slider', key: 'coils', label: 'Coils', min: 2.5, max: 6, step: 0.25, defaultValue: 4 },
  { type: 'slider', key: 'clouds', label: 'Clouds', min: 0.4, max: 1, step: 0.05, defaultValue: 0.75 },
  granularityParam({ min: 0.75 }),
];

const TAU = Math.PI * 2;
/** One dragon per cell; all sizes are shares of the canvas's short side. */
const CELL_X = 1.62;
const CELL_Y = 1.14;
const SAMPLES = 220;
const HEAD = 0.37;
type Ctx = CanvasRenderingContext2D;

interface Body {
  x: Float64Array;
  y: Float64Array;
  /** Unit normal towards the belly. */
  nx: Float64Array;
  ny: Float64Array;
  w: Float64Array;
  angle: Float64Array;
  length: number;
}

interface Look {
  coat: string;
  shade: string;
  glint: string;
  belly: string;
  bellyLine: string;
  fin: string;
  mane: string;
  maneLine: string;
  horn: string;
  hornLine: string;
  mouth: string;
  tongue: string;
  tooth: string;
  iris: string;
  ink: string;
  gap: string;
  /** Smallest line width in plane units. */
  thin: number;
}

/** From tail to head. The body swings around the head, below it or above it. */
const COURSE: readonly Point[] = [
  { x: 0.7, y: -0.4 },
  { x: 0.66, y: -0.02 },
  { x: 0.42, y: 0.32 },
  { x: 0.0, y: 0.35 },
  { x: -0.42, y: 0.31 },
  { x: -0.62, y: -0.02 },
  { x: -0.44, y: -0.3 },
  { x: -0.2, y: -0.17 },
];

function growBody(random: Rand, bodyWidth: number, coils: number): Body {
  const below = random() < 0.55 ? 1 : -1;
  const phase = random() * TAU;
  const course = COURSE.map(({ x, y }, i) => {
    const loose = i === COURSE.length - 1 ? 0.03 : 0.07;
    return { x: x + (random() - 0.5) * loose, y: y * below + (random() - 0.5) * loose };
  });
  const dense: Point[] = [];
  for (let i = 0; i < course.length - 1; i++) {
    const [p0, p1, p2, p3] = [course[Math.max(0, i - 1)], course[i], course[i + 1], course[Math.min(course.length - 1, i + 2)]];
    for (let s = 0; s < 24; s++) {
      const t = s / 24;
      const spline = (a: number, b: number, c: number, d: number) =>
        0.5 * (2 * b + (c - a) * t + (2 * a - 5 * b + 4 * c - d) * t * t + (3 * b - a - 3 * c + d) * t * t * t);
      dense.push({ x: spline(p0.x, p1.x, p2.x, p3.x), y: spline(p0.y, p1.y, p2.y, p3.y) });
    }
  }
  const swing = Math.min(0.21, 0.76 / coils);
  const waved = dense.map((point, i) => {
    const [a, b] = [dense[Math.max(0, i - 1)], dense[Math.min(dense.length - 1, i + 1)]];
    const long = Math.hypot(b.x - a.x, b.y - a.y) || 1;
    const u = i / (dense.length - 1);
    const fade = Math.min(1, u * 5 + 0.15) * Math.min(1, (1 - u) * 6);
    const off = Math.sin(u * coils * TAU + phase) * swing * fade;
    return { x: point.x - ((b.y - a.y) / long) * off, y: point.y + ((b.x - a.x) / long) * off };
  });
  const lengths = [0];
  for (let i = 1; i < waved.length; i++) lengths.push(lengths[i - 1] + Math.hypot(waved[i].x - waved[i - 1].x, waved[i].y - waved[i - 1].y));
  const total = lengths[lengths.length - 1];
  const make = () => new Float64Array(SAMPLES + 1);
  const body: Body = { x: make(), y: make(), nx: make(), ny: make(), w: make(), angle: make(), length: total };
  let segment = 1;
  for (let j = 0; j <= SAMPLES; j++) {
    const at = (j / SAMPLES) * total;
    while (segment < waved.length - 1 && lengths[segment] < at) segment++;
    const t = (at - lengths[segment - 1]) / (lengths[segment] - lengths[segment - 1] || 1);
    body.x[j] = waved[segment - 1].x + (waved[segment].x - waved[segment - 1].x) * t;
    body.y[j] = waved[segment - 1].y + (waved[segment].y - waved[segment - 1].y) * t;
  }
  // Even bends: a sharp turn would fold the scales on its inside
  for (let pass = 0; pass < 70; pass++) {
    for (const list of [body.x, body.y]) {
      let before = list[0];
      for (let j = 1; j < SAMPLES; j++) {
        const here = list[j];
        list[j] = (before + here * 2 + list[j + 1]) / 4;
        before = here;
      }
    }
  }
  for (let j = 0; j <= SAMPLES; j++) {
    const [a, b] = [Math.max(0, j - 3), Math.min(SAMPLES, j + 3)];
    const angle = Math.atan2(body.y[b] - body.y[a], body.x[b] - body.x[a]);
    const u = j / SAMPLES;
    body.angle[j] = angle;
    body.nx[j] = -Math.sin(angle);
    body.ny[j] = Math.cos(angle);
    body.w[j] = 0.135 * bodyWidth * (0.13 + 0.87 * Math.min(1, u / 0.42) ** 0.8) * (1 - 0.12 * Math.max(0, (u - 0.72) / 0.28));
  }
  return body;
}

function strokeOf(ctx: Ctx, color: string, width: number) {
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
}

function cut(ctx: Ctx, fill: string, gap: string, width: number) {
  strokeOf(ctx, gap, width);
  ctx.stroke();
  ctx.fillStyle = fill;
  ctx.fill();
}

/** A tapering lock of hair or flame that starts at the origin of `angle` and bends in an S. */
function traceLock(ctx: Ctx, x: number, y: number, angle: number, long: number, wide: number, bend: number) {
  const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
  const at = (a: number, b: number): [number, number] => [x + (cos * a - sin * b) * long, y + (sin * a + cos * b) * long];
  const w = wide / long;
  ctx.moveTo(...at(0, -w * 0.5));
  ctx.bezierCurveTo(...at(0.3, -w * 0.75 - bend * 0.75), ...at(0.66, -w * 0.45 - bend * 0.25), ...at(1, bend));
  ctx.bezierCurveTo(...at(0.74, bend * 0.45 + w * 0.3), ...at(0.4, w * 0.75 - bend * 0.55), ...at(0, w * 0.5));
  ctx.closePath();
}

function drawBody(ctx: Ctx, body: Body, look: Look) {
  const { thin, gap } = look;
  const at = (j: number, v: number): [number, number] => {
    const k = Math.max(0, Math.min(SAMPLES, j));
    const i = Math.min(SAMPLES - 1, Math.floor(k));
    const t = k - i;
    const mix = (list: Float64Array) => list[i] + (list[i + 1] - list[i]) * t;
    const off = v * mix(body.w);
    return [mix(body.x) + mix(body.nx) * off, mix(body.y) + mix(body.ny) * off];
  };
  const side = (from: number, to: number, v: number, begin: boolean) => {
    const step = to > from ? 2 : -2;
    if (begin) ctx.moveTo(...at(from, v));
    for (let j = from; step > 0 ? j <= to : j >= to; j += step) ctx.lineTo(...at(j, v));
    ctx.lineTo(...at(to, v));
  };
  const outline = () => {
    ctx.beginPath();
    side(0, SAMPLES, -0.5, true);
    side(SAMPLES, 0, 0.5, false);
    ctx.closePath();
  };
  const perSample = body.length / SAMPLES;

  // Flame at the end of the tail
  const tail = body.angle[4] + Math.PI;
  for (const [turn, long, bend] of [[-0.8, 0.15, -0.34], [0.8, 0.15, 0.34], [-0.4, 0.21, -0.3], [0.4, 0.21, 0.3], [0, 0.27, 0.24]]) {
    ctx.beginPath();
    traceLock(ctx, body.x[2], body.y[2], tail + turn, long, 0.04, bend);
    cut(ctx, look.mane, gap, Math.max(0.012, thin));
  }

  outline();
  strokeOf(ctx, gap, 0.034);
  ctx.stroke();

  // Fins on the back, each one lying over the next towards the tail
  const finStep = Math.max(0.058, thin * 6) / perSample;
  for (let j = 6; j < SAMPLES - 6; j += finStep) {
    const i = Math.round(j);
    const tall = body.w[i] * 0.55 + 0.02;
    const [x, y] = at(i, -0.42);
    const out = body.angle[i] - Math.PI / 2 - 0.5;
    ctx.beginPath();
    traceLock(ctx, x, y, out, tall * 1.3, finStep * perSample * 1.0, -0.34);
    cut(ctx, look.fin, gap, Math.max(0.007, thin));
  }

  outline();
  ctx.fillStyle = look.coat;
  ctx.fill();

  // Scales: rows from the tail up, so every free edge lies over the row behind it
  let j = 5;
  let row = 0;
  const lanes = 5;
  while (j < SAMPLES) {
    const w = body.w[Math.round(j)];
    const pitch = Math.max(w * 0.27, thin * 3.4);
    const step = pitch / perSample;
    if (w > thin * 9) {
      ctx.beginPath();
      for (let k = 0; k < lanes; k++) {
        const spread = (value: number) => -0.5 + 0.74 * (0.5 - 0.5 * Math.cos(Math.min(1, Math.max(0, value)) * Math.PI * 0.86));
        const from = spread((k + (row % 2) * 0.5 - 0.25) / lanes);
        const to = spread((k + 1 + (row % 2) * 0.5 - 0.25) / lanes);
        if (to - from < 0.02) continue;
        const middle = (from + to) / 2;
        ctx.moveTo(...at(j + step * 0.4, from));
        ctx.bezierCurveTo(...at(j - step * 0.65, from), ...at(j - step * 1.0, middle - (to - from) * 0.22), ...at(j - step * 1.05, middle));
        ctx.bezierCurveTo(...at(j - step * 1.0, middle + (to - from) * 0.22), ...at(j - step * 0.65, to), ...at(j + step * 0.4, to));
      }
      ctx.fillStyle = look.coat;
      ctx.fill();
      strokeOf(ctx, look.shade, Math.max(w * 0.036, thin * 0.8));
      ctx.stroke();
      // A small glint in every scale of the two middle lanes
      if (w * 0.05 > thin * 0.7) {
        strokeOf(ctx, look.glint, w * 0.04);
        ctx.beginPath();
        for (const v of row % 2 ? [-0.2] : [-0.33, -0.06]) {
          ctx.moveTo(...at(j - step * 0.5, v));
          ctx.lineTo(...at(j - step * 0.05, v));
        }
        ctx.stroke();
      }
    }
    j += step;
    row++;
  }

  // Banded belly
  ctx.beginPath();
  side(0, SAMPLES, 0.2, true);
  side(SAMPLES, 0, 0.5, false);
  ctx.closePath();
  ctx.fillStyle = look.belly;
  ctx.fill();
  strokeOf(ctx, look.bellyLine, Math.max(0.0035, thin * 0.8));
  ctx.beginPath();
  side(4, SAMPLES, 0.2, true);
  const band = Math.max(0.03, thin * 4) / perSample;
  for (let k = 8; k < SAMPLES; k += band) {
    ctx.moveTo(...at(k, 0.2));
    ctx.quadraticCurveTo(...at(k - band * 0.5, 0.34), ...at(k - band * 0.1, 0.5));
  }
  ctx.stroke();
}

/** A bent leg with a tuft at the elbow and a foot of five claws. It starts at the origin and reaches along +x. */
function drawLeg(ctx: Ctx, look: Look, s: number, bend: number, grip: number) {
  const { gap, thin } = look;
  const knee = { x: s * 0.42, y: bend * s * 0.3 };
  const foot = { x: s * 0.98, y: bend * s * 0.02 };
  for (const [turn, long] of [[2.5, 0.42], [2.05, 0.5], [1.6, 0.4]]) {
    ctx.beginPath();
    traceLock(ctx, knee.x, knee.y, bend * turn * 0.85, s * long, s * 0.13, -bend * 0.25);
    cut(ctx, look.mane, gap, Math.max(0.009, thin));
  }
  // Toes first, the palm lies over their roots
  const heading = Math.atan2(foot.y - knee.y, foot.x - knee.x);
  const toes = [-1.9, -0.9, -0.28, 0.34, 1.0].map((turn) => heading + bend * turn * (0.92 + grip * 0.2));
  for (const [i, angle] of toes.entries()) {
    const long = s * (i === 0 ? 0.2 : i === 4 ? 0.25 : 0.3);
    const curl = i === 0 ? -bend : bend;
    const tip = { x: foot.x + Math.cos(angle) * long, y: foot.y + Math.sin(angle) * long };
    const turned = angle + curl * 0.3;
    ctx.beginPath();
    ctx.moveTo(foot.x, foot.y);
    ctx.lineTo(tip.x, tip.y);
    strokeOf(ctx, gap, s * 0.115 + Math.max(0.012, thin * 1.6));
    ctx.stroke();
    ctx.beginPath();
    traceLock(ctx, tip.x - Math.cos(turned) * s * 0.02, tip.y - Math.sin(turned) * s * 0.02, turned, s * 0.3, s * 0.1, curl * 0.42);
    cut(ctx, look.horn, gap, Math.max(0.009, thin));
    ctx.beginPath();
    ctx.moveTo(foot.x, foot.y);
    ctx.lineTo(tip.x, tip.y);
    strokeOf(ctx, look.coat, s * 0.115);
    ctx.stroke();
  }
  const limb = () => {
    ctx.beginPath();
    ctx.moveTo(-s * 0.06, -s * 0.2);
    ctx.bezierCurveTo(s * 0.16, bend * s * 0.12 - s * 0.24, knee.x, knee.y - s * 0.16, knee.x + s * 0.12, knee.y - s * 0.13);
    ctx.quadraticCurveTo(foot.x - s * 0.2, foot.y - s * 0.1, foot.x + s * 0.02, foot.y - s * 0.11);
    ctx.quadraticCurveTo(foot.x + s * 0.15, foot.y, foot.x + s * 0.02, foot.y + s * 0.11);
    ctx.quadraticCurveTo(foot.x - s * 0.2, foot.y + s * 0.08, knee.x + s * 0.12, knee.y + s * 0.1);
    ctx.bezierCurveTo(knee.x - s * 0.1, knee.y + s * 0.16, s * 0.1, bend * s * 0.12 + s * 0.24, -s * 0.06, s * 0.2);
    ctx.closePath();
  };
  limb();
  cut(ctx, look.coat, gap, Math.max(0.012, thin * 1.6));
  // Cover the seam at the shoulder
  ctx.fillStyle = look.coat;
  ctx.beginPath();
  ctx.ellipse(-s * 0.04, 0, s * 0.16, s * 0.2, 0, 0, TAU);
  ctx.fill();
  if (s * 0.05 < thin * 1.6) return;
  ctx.save();
  limb();
  ctx.clip();
  strokeOf(ctx, look.shade, Math.max(s * 0.022, thin * 0.8));
  ctx.beginPath();
  for (let i = 0; i < 3; i++) {
    for (let k = -2; k < 3; k++) {
      const x = s * (0.08 + i * 0.13);
      const y = bend * x * 0.62 + (k + (i % 2) * 0.5) * s * 0.11;
      ctx.moveTo(x + s * 0.04, y - s * 0.05);
      ctx.quadraticCurveTo(x - s * 0.07, y, x + s * 0.04, y + s * 0.05);
    }
  }
  for (let i = 0; i < 4; i++) {
    const t = 0.24 + i * 0.17;
    const x = knee.x + (foot.x - knee.x) * t;
    const y = knee.y + (foot.y - knee.y) * t;
    ctx.moveTo(x + s * 0.01, y - s * 0.09);
    ctx.quadraticCurveTo(x + s * 0.05, y, x, y + s * 0.07);
  }
  ctx.stroke();
  ctx.restore();
}

/** Head in profile, looking right. The neck ends at the origin; the head is about 1.2 long. */
function drawHead(ctx: Ctx, look: Look, random: Rand) {
  const thin = look.thin / HEAD;
  const { gap } = look;
  const gapWidth = Math.max(0.035, thin * 1.5);
  const line = Math.max(0.017, thin);
  ctx.translate(0.36, 0.0);

  const horn = (dx: number, dy: number, tint: string) => {
    ctx.beginPath();
    ctx.moveTo(-0.1 + dx, -0.32 + dy);
    ctx.bezierCurveTo(-0.24 + dx, -0.58 + dy, -0.5 + dx, -0.66 + dy, -0.82 + dx, -0.7 + dy);
    ctx.bezierCurveTo(-0.66 + dx, -0.62 + dy, -0.56 + dx, -0.56 + dy, -0.47 + dx, -0.5 + dy);
    ctx.bezierCurveTo(-0.56 + dx, -0.47 + dy, -0.64 + dx, -0.47 + dy, -0.74 + dx, -0.44 + dy);
    ctx.bezierCurveTo(-0.6 + dx, -0.4 + dy, -0.46 + dx, -0.38 + dy, -0.36 + dx, -0.41 + dy);
    ctx.bezierCurveTo(-0.3 + dx, -0.36 + dy, -0.26 + dx, -0.32 + dy, -0.23 + dx, -0.26 + dy);
    ctx.closePath();
    cut(ctx, tint, gap, gapWidth);
  };
  horn(0.14, -0.05, lerpColor(look.horn, look.ink, 0.2));

  // Mane: long locks streaming back, the outer ones first
  const sway = random() * 0.3;
  const locks: [number, number, number, number, number][] = [
    [-0.2, -0.26, -2.62, 0.62, -0.2], [-0.12, 0.2, 2.35, 0.6, 0.22], [-0.28, -0.2, -2.86, 0.78, 0.2], [-0.2, 0.2, 2.66, 0.74, -0.2],
    [-0.3, -0.1, -3.05, 0.84, -0.18], [-0.26, 0.12, 2.9, 0.86, 0.2], [-0.24, 0.02, 3.12, 0.7, 0.16], [-0.12, -0.16, -2.8, 0.44, -0.2], [-0.08, 0.14, 2.6, 0.42, 0.2],
  ];
  for (const [i, [x, y, angle, long, bend]] of locks.entries()) {
    const turned = angle + (random() - 0.5) * 0.16;
    const reach = long * (0.9 + random() * 0.2);
    ctx.beginPath();
    traceLock(ctx, x, y, turned, reach, 0.17, bend * (1 + sway));
    cut(ctx, i % 2 ? look.mane : lerpColor(look.mane, look.maneLine, 0.22), gap, gapWidth);
    if (thin > 0.02) continue;
    strokeOf(ctx, look.maneLine, line * 0.8);
    ctx.beginPath();
    const [cos, sin] = [Math.cos(turned) * reach, Math.sin(turned) * reach];
    const b = bend * (1 + sway);
    ctx.moveTo(x + cos * 0.2 + sin * b * 0.18, y + sin * 0.2 - cos * b * 0.18);
    ctx.quadraticCurveTo(x + cos * 0.5 + sin * b * 0.18, y + sin * 0.5 - cos * b * 0.18, x + cos * 0.8 - sin * b * 0.42, y + sin * 0.8 + cos * b * 0.42);
    ctx.stroke();
  }

  // Beard under the chin
  for (const [x, y, angle, long, bend] of [[0.12, 0.3, 2.2, 0.34, 0.25], [0.24, 0.33, 1.85, 0.38, 0.25], [0.37, 0.32, 1.6, 0.34, -0.25]]) {
    ctx.beginPath();
    traceLock(ctx, x, y, angle, long, 0.13, bend);
    cut(ctx, look.mane, gap, gapWidth);
  }

  // Lower jaw, throat of the mouth, tongue
  ctx.beginPath();
  ctx.moveTo(-0.26, 0.12);
  ctx.bezierCurveTo(-0.12, 0.3, 0.06, 0.39, 0.26, 0.39);
  ctx.bezierCurveTo(0.44, 0.39, 0.6, 0.33, 0.64, 0.2);
  ctx.bezierCurveTo(0.54, 0.24, 0.42, 0.24, 0.3, 0.2);
  ctx.lineTo(0.0, 0.02);
  ctx.closePath();
  cut(ctx, look.coat, gap, gapWidth);
  ctx.beginPath();
  ctx.moveTo(-0.04, 0.09);
  ctx.quadraticCurveTo(0.16, 0.27, 0.34, 0.27);
  ctx.quadraticCurveTo(0.5, 0.27, 0.6, 0.22);
  ctx.lineTo(0.66, -0.08);
  ctx.lineTo(0.2, -0.08);
  ctx.closePath();
  ctx.fillStyle = look.mouth;
  ctx.fill();
  ctx.beginPath();
  ctx.moveTo(0.06, 0.14);
  ctx.bezierCurveTo(0.22, 0.06, 0.4, 0.24, 0.56, 0.13);
  ctx.bezierCurveTo(0.66, 0.06, 0.74, 0.06, 0.8, 0.0);
  ctx.bezierCurveTo(0.8, 0.14, 0.72, 0.2, 0.6, 0.23);
  ctx.bezierCurveTo(0.44, 0.31, 0.2, 0.27, 0.06, 0.14);
  ctx.closePath();
  cut(ctx, look.tongue, look.mouth, line);
  // Lower teeth
  ctx.fillStyle = look.tooth;
  ctx.beginPath();
  for (const [x, y, tall] of [[0.18, 0.225, 0.07], [0.27, 0.25, 0.06], [0.52, 0.255, 0.13]]) {
    ctx.moveTo(x - 0.032, y);
    ctx.quadraticCurveTo(x - 0.01, y - tall * 0.5, x + 0.012, y - tall);
    ctx.quadraticCurveTo(x + 0.03, y - tall * 0.4, x + 0.034, y);
  }
  ctx.fill();
  strokeOf(ctx, look.belly, Math.max(0.03, thin));
  ctx.beginPath();
  ctx.moveTo(0.1, 0.225);
  ctx.quadraticCurveTo(0.24, 0.3, 0.38, 0.295);
  ctx.quadraticCurveTo(0.52, 0.29, 0.6, 0.235);
  ctx.stroke();

  // Upper teeth, a long fang in front
  ctx.fillStyle = look.tooth;
  ctx.beginPath();
  for (const [x, y, tall] of [[0.2, -0.0, 0.09], [0.3, -0.02, 0.08], [0.4, -0.04, 0.08], [0.6, -0.04, 0.19]]) {
    ctx.moveTo(x - 0.04, y - 0.02);
    ctx.quadraticCurveTo(x - 0.02, y + tall * 0.6, x - 0.03, y + tall);
    ctx.quadraticCurveTo(x + 0.035, y + tall * 0.6, x + 0.04, y - 0.02);
  }
  ctx.fill();

  // Skull and snout
  const skull = () => {
    ctx.beginPath();
    ctx.moveTo(-0.3, -0.12);
    ctx.bezierCurveTo(-0.32, -0.34, -0.14, -0.44, 0.02, -0.38);
    ctx.bezierCurveTo(0.12, -0.34, 0.14, -0.25, 0.24, -0.235);
    ctx.bezierCurveTo(0.36, -0.22, 0.42, -0.25, 0.49, -0.31);
    ctx.bezierCurveTo(0.56, -0.38, 0.7, -0.37, 0.74, -0.27);
    ctx.bezierCurveTo(0.79, -0.2, 0.8, -0.1, 0.73, -0.045);
    ctx.bezierCurveTo(0.64, 0.01, 0.52, -0.05, 0.42, -0.03);
    ctx.bezierCurveTo(0.28, 0.0, 0.16, -0.01, 0.06, 0.07);
    ctx.bezierCurveTo(-0.04, 0.17, -0.16, 0.22, -0.26, 0.17);
    ctx.closePath();
  };
  skull();
  cut(ctx, look.coat, gap, gapWidth);

  // Lip, wrinkles over the snout, nostril
  strokeOf(ctx, look.belly, Math.max(0.034, thin));
  ctx.beginPath();
  ctx.moveTo(0.73, -0.08);
  ctx.bezierCurveTo(0.64, -0.025, 0.52, -0.09, 0.42, -0.07);
  ctx.bezierCurveTo(0.28, -0.04, 0.14, -0.05, 0.03, 0.04);
  ctx.stroke();
  strokeOf(ctx, look.shade, line);
  ctx.beginPath();
  for (const x of [0.3, 0.375, 0.45]) {
    ctx.moveTo(x, -0.215 - (x - 0.3) * 0.22);
    ctx.quadraticCurveTo(x + 0.05, -0.16, x + 0.01, -0.115);
  }
  ctx.moveTo(0.54, -0.2);
  ctx.bezierCurveTo(0.55, -0.3, 0.7, -0.3, 0.7, -0.21);
  ctx.bezierCurveTo(0.7, -0.15, 0.62, -0.14, 0.61, -0.2);
  ctx.stroke();
  ctx.fillStyle = look.mouth;
  ctx.beginPath();
  ctx.ellipse(0.655, -0.205, 0.035, 0.026, -0.4, 0, TAU);
  ctx.fill();

  // Frill behind the cheek
  for (const [x, y, angle, long] of [[-0.1, 0.14, 2.35, 0.36], [-0.26, -0.13, -2.75, 0.42], [-0.22, 0.12, 2.65, 0.46], [-0.28, -0.05, -3.0, 0.48], [-0.24, 0.04, 2.98, 0.52]]) {
    ctx.beginPath();
    traceLock(ctx, x, y, angle, long, 0.16, angle > 0 ? 0.2 : -0.2);
    cut(ctx, look.fin, gap, gapWidth * 0.8);
  }

  // Eye under a flaming brow
  ctx.beginPath();
  ctx.arc(0.09, -0.17, 0.108, 0, TAU);
  cut(ctx, look.tooth, look.ink, Math.max(0.05, thin * 1.5));
  ctx.fillStyle = look.iris;
  ctx.beginPath();
  ctx.arc(0.115, -0.165, 0.078, 0, TAU);
  ctx.fill();
  ctx.fillStyle = look.ink;
  ctx.beginPath();
  ctx.arc(0.13, -0.165, 0.042, 0, TAU);
  ctx.fill();
  for (const [x, y, angle, long, bend] of [[0.17, -0.27, -2.75, 0.42, -0.3], [0.2, -0.25, -2.98, 0.36, -0.24]]) {
    ctx.beginPath();
    traceLock(ctx, x, y, angle, long, 0.13, bend);
    cut(ctx, look.mane, gap, Math.max(0.022, thin));
  }
  horn(0, 0, look.horn);
  strokeOf(ctx, look.hornLine, line);
  ctx.beginPath();
  for (const [x, y] of [[-0.2, -0.36], [-0.26, -0.42], [-0.33, -0.47]]) {
    ctx.moveTo(x - 0.05, y + 0.05);
    ctx.lineTo(x + 0.025, y - 0.03);
  }
  ctx.stroke();
  // Ear
  ctx.beginPath();
  ctx.moveTo(-0.17, -0.2);
  ctx.bezierCurveTo(-0.26, -0.34, -0.42, -0.36, -0.54, -0.31);
  ctx.bezierCurveTo(-0.44, -0.2, -0.32, -0.12, -0.17, -0.2);
  ctx.closePath();
  cut(ctx, look.coat, gap, gapWidth * 0.8);
  ctx.beginPath();
  ctx.moveTo(-0.23, -0.215);
  ctx.quadraticCurveTo(-0.34, -0.3, -0.45, -0.295);
  ctx.quadraticCurveTo(-0.34, -0.2, -0.23, -0.215);
  ctx.fillStyle = look.belly;
  ctx.fill();

  // Whiskers
  const lift = random() * 0.12;
  for (const [width, color] of [[0.036 + gapWidth, gap], [0.036, look.mane]] as const) {
    strokeOf(ctx, color, Math.max(width, thin * 1.2));
    ctx.beginPath();
    ctx.moveTo(0.7, -0.12);
    ctx.bezierCurveTo(0.95, 0.02, 1.02, -0.36 - lift, 1.22, -0.36 - lift);
    ctx.bezierCurveTo(1.38, -0.36 - lift, 1.4, -0.14, 1.27, -0.16);
    ctx.moveTo(0.62, -0.05);
    ctx.bezierCurveTo(0.76, 0.2, 0.66, 0.46 + lift, 0.86, 0.56 + lift);
    ctx.bezierCurveTo(1.0, 0.62 + lift, 1.06, 0.44, 0.95, 0.42);
    ctx.stroke();
  }
}

/** Pearl of radius 1 in a wreath of flames that stream along -x. */
function drawPearl(ctx: Ctx, pearl: string, flame: string, core: string, shine: string, gap: string, thin: number) {
  for (const [turn, long, bend] of [[2.1, 1.7, -0.3], [-2.1, 1.7, 0.3], [2.6, 2.4, -0.24], [-2.6, 2.4, 0.24], [3.1, 2.9, 0.18]]) {
    ctx.beginPath();
    traceLock(ctx, Math.cos(turn) * 0.5, Math.sin(turn) * 0.5, turn + (3.14 * Math.sign(turn) - turn) * 0.45, long, 1.0, bend);
    cut(ctx, flame, gap, Math.max(0.16, thin * 1.4));
    ctx.beginPath();
    traceLock(ctx, Math.cos(turn) * 0.5, Math.sin(turn) * 0.5, turn + (3.14 * Math.sign(turn) - turn) * 0.45, long * 0.68, 0.5, bend);
    ctx.fillStyle = core;
    ctx.fill();
  }
  ctx.beginPath();
  ctx.arc(0, 0, 1, 0, TAU);
  cut(ctx, pearl, gap, Math.max(0.3, thin * 1.6));
  strokeOf(ctx, shine, Math.max(0.12, thin));
  ctx.beginPath();
  for (let i = 0; i <= 40; i++) {
    const a = 0.6 + (i / 40) * TAU * 1.4;
    const r = 0.72 - (i / 40) * 0.56;
    ctx.lineTo(Math.cos(a) * r, Math.sin(a) * r);
  }
  ctx.stroke();
}

interface CloudLook {
  fill: string;
  band: string;
  line: string;
  gap: string;
}

/** One curl: a disc whose outline winds inwards as a spiral with even spacing. */
function drawCurl(ctx: Ctx, look: CloudLook, x: number, y: number, r: number, start: number, dir: number, thin: number) {
  ctx.beginPath();
  ctx.arc(x, y, r, 0, TAU);
  cut(ctx, look.fill, look.gap, Math.max(0.02, thin * 2));
  const width = Math.max(r * 0.075, thin);
  if (r < width * 3) return;
  const turns = Math.min(2.4, Math.max(1.2, (r * 0.24) / width));
  const steps = Math.ceil(26 * turns);
  const winding = () => {
    ctx.beginPath();
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      const a = start + dir * t * turns * TAU;
      const d = (r - width / 2) * (1 - 0.86 * t);
      ctx.lineTo(x + Math.cos(a) * d, y + Math.sin(a) * d);
    }
  };
  if (r * 0.12 > thin * 1.6) {
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(0.86, 0.86);
    ctx.translate(-x, -y);
    winding();
    strokeOf(ctx, look.band, r * 0.13);
    ctx.stroke();
    ctx.restore();
  }
  ctx.beginPath();
  ctx.arc(x, y, r - width / 2, 0, TAU);
  strokeOf(ctx, look.line, width);
  ctx.stroke();
  winding();
  ctx.stroke();
}

/** A bank of curls about 2 wide and 1 high, with streamers that trail off to one side. */
function drawCloud(ctx: Ctx, look: CloudLook, s: number, random: Rand, thin: number) {
  const dir = random() < 0.5 ? 1 : -1;
  const wobble = Array.from({ length: 6 }, () => 0.9 + random() * 0.2);
  // Streamers
  for (const [y, long, thick] of [[0.2, 2.1, 0.2], [0.4, 1.55, 0.17]]) {
    const trace = (grow: number) => {
      ctx.beginPath();
      ctx.moveTo(-dir * s * 0.2, s * (y - thick * grow));
      ctx.bezierCurveTo(dir * s * 0.7, s * (y - thick * grow - 0.16), dir * s * 1.1, s * (y + 0.06), dir * s * long, s * (y - 0.1));
      ctx.bezierCurveTo(dir * s * 1.2, s * (y + 0.3 * grow), dir * s * 0.6, s * (y + thick * grow), -dir * s * 0.2, s * (y + thick * grow));
      ctx.closePath();
    };
    trace(1);
    cut(ctx, look.line, look.gap, Math.max(0.02, thin * 2));
    if (s * 0.05 < thin) continue;
    trace(0.62);
    ctx.fillStyle = look.fill;
    ctx.fill();
  }
  const curls: [number, number, number, number][] = [
    [-0.62, 0.12, 0.36, 1], [0.6, 0.16, 0.32, -1], [-0.2, -0.24, 0.42, 1], [0.32, -0.12, 0.36, -1], [-0.98, 0.32, 0.22, 1], [0.02, 0.24, 0.32, -1],
  ];
  for (const [i, [x, y, r, turn]] of curls.entries()) {
    drawCurl(ctx, look, dir * x * s, y * s, r * s * wobble[i], turn * dir > 0 ? 0.6 : Math.PI - 0.6, turn * dir, thin);
  }
}

// scheme-mode: semantic — a strong foreground per dragon, others for mane and fins, a cool tint for clouds, bg gaps
export const cloudDragonCoils: PatternGenerator = {
  name: 'cloud-dragon-coils',
  displayName: 'Cloud Dragon Coils',
  description:
    'A long scaled dragon with horns, whiskers, a streaming mane and five-clawed feet winds in and out of curling clouds after a flaming pearl. East Asian dragon, year of the dragon, festival, legend.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const bodyWidth = getParam(options, paramDefs, 'bodyWidth');
    const coils = getParam(options, paramDefs, 'coils');
    const clouds = getParam(options, paramDefs, 'clouds');
    const granularity = getParam(options, paramDefs, 'granularity');
    const place = forkPlaces(rand);

    const unit = Math.min(width, height) / granularity;
    const seen = pictureTest(options, { unit });
    const thin = 1 / unit;

    const night = contrastRatio(bg, '#ffffff') > contrastRatio(bg, '#000000');
    const visible = fgColors.filter((color) => contrastRatio(color, bg) >= 1.35);
    const pool = visible.length > 0 ? visible : fgColors;
    const far = pool.reduce((best, color) => (contrastRatio(color, bg) > contrastRatio(best, bg) ? color : best));
    const tones = [bg, ...fgColors].sort((a, b) => contrastRatio(a, '#ffffff') - contrastRatio(b, '#ffffff'));
    const [pale, ink] = [tones[0], tones[tones.length - 1]];
    const strong = withoutColor(pool.filter((color) => contrastRatio(color, bg) >= 2.2), far);
    const coats = strong.length > 0 ? strong : pool;
    const water = nearestHue(withoutColor(pool, night ? pale : ink), 215);
    const gold = nearestHue(pool, 44);
    const fire = nearestHue(pool, 12);
    const first = Math.floor(place(0)() * coats.length);

    const cloudLook: CloudLook = {
      fill: lerpColor(bg, water, night ? 0.24 : 0.12),
      band: lerpColor(bg, water, night ? 0.44 : 0.34),
      line: lerpColor(water, bg, night ? 0.12 : 0.18),
      gap: bg,
    };

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);

    const cols = Math.ceil(width / 2 / unit / CELL_X) + 1;
    const rows = Math.ceil(height / 2 / unit / CELL_Y) + 1;
    const cells: { col: number; row: number; x: number; y: number; flip: number }[] = [];
    const sideFirst = place(1)() < 0.5 ? 1 : -1;
    const [shiftX, shiftY] = [(place(2)() - 0.5) * 0.24, (place(3)() - 0.5) * 0.12];
    for (let row = -rows; row <= rows; row++) {
      for (let col = -cols - 1; col <= cols; col++) {
        const flip = (row + col) % 2 === 0 ? sideFirst : -sideFirst;
        cells.push({ col, row, x: (col + (row % 2 ? 0.5 : 0)) * CELL_X + shiftX, y: row * CELL_Y + shiftY, flip });
      }
    }

    // Quiet lines of wind behind everything, each ending in a small curl
    strokeOf(ctx, lerpColor(bg, water, night ? 0.34 : 0.26), Math.max(0.007, thin));
    for (const { col, row, x, y } of cells) {
      const random = place(4, col, row);
      for (let i = 0; i < 6; i++) {
        const [dx, dy, long, turn] = [random(), random(), random(), random()];
        const px = x + (dx - 0.5) * CELL_X;
        const py = y + ((i + dy) / 6 - 0.5) * CELL_Y;
        if (!seen(px, py, 0.4)) continue;
        const dir = turn < 0.5 ? 1 : -1;
        const reach = 0.16 + long * 0.16;
        ctx.beginPath();
        ctx.moveTo(px - dir * reach, py);
        ctx.bezierCurveTo(px - dir * reach * 0.4, py - 0.03, px, py + 0.025, px + dir * reach * 0.6, py);
        ctx.bezierCurveTo(px + dir * (reach * 0.6 + 0.09), py - 0.03, px + dir * (reach * 0.6 + 0.05), py - 0.1, px + dir * reach * 0.6, py - 0.07);
        ctx.bezierCurveTo(px + dir * (reach * 0.6 - 0.02), py - 0.05, px + dir * (reach * 0.6 + 0.01), py - 0.03, px + dir * (reach * 0.6 + 0.03), py - 0.045);
        ctx.moveTo(px - dir * reach * 0.7, py + 0.03);
        ctx.quadraticCurveTo(px - dir * reach * 0.2, py + 0.015, px + dir * reach * 0.3, py + 0.035);
        ctx.stroke();
      }
    }

    const puff = (x: number, y: number, s: number, random: Rand) => {
      if (!seen(x, y, s * 2.2)) return;
      ctx.save();
      ctx.translate(x, y);
      drawCloud(ctx, cloudLook, s, random, thin);
      ctx.restore();
    };

    // Clouds behind the dragons
    for (const { col, row, x, y } of cells) {
      const random = place(5, col, row);
      const [dx, dy, size] = [random(), random(), random()];
      puff(x + (dx - 0.5) * 0.3, y + 0.02 + (dy - 0.5) * 0.12, (0.13 + size * 0.03) * (0.6 + 0.5 * clouds), random);
      const [ex, ey, more] = [random(), random(), random()];
      if (more < clouds) puff(x + CELL_X * 0.3 + (ex - 0.5) * 0.2, y - CELL_Y * 0.42 + (ey - 0.5) * 0.1, 0.12, random);
    }

    for (const { col, row, x, y, flip } of cells) {
      if (!seen(x, y, 1.12)) continue;
      const random = place(6, col, row);
      const body = growBody(random, bodyWidth, coils);
      const coat = coats[wrapIndex(first + col + row * 2, coats.length)];
      const others = withoutColor(pool, coat);
      const accent = others[Math.floor(random() * others.length)];
      const second = withoutColor(others, accent);
      const third = second[Math.floor(random() * second.length)];
      // With one foreground colour every part is a tint of it that still stands out from the background
      const soft = lerpColor(coat, bg, 0.52);
      const mane = contrastingColor(coat, [accent, third, soft], 1.45);
      const fin = contrastingColor(coat, [third, accent, soft], 1.45);
      const belly = contrastingColor(coat, [lerpColor(coat, pale, 0.72), lerpColor(coat, ink, 0.6)], 1.5);
      const horn = contrastingColor(coat, [lerpColor(gold, pale, 0.45), lerpColor(coat, bg, 0.35)], 1.4);
      const look: Look = {
        coat,
        shade: contrastingColor(coat, [lerpColor(coat, ink, 0.55), lerpColor(coat, pale, 0.7)], 1.6),
        glint: lerpColor(coat, pale, 0.45),
        belly,
        bellyLine: lerpColor(belly, coat, 0.75),
        fin,
        mane,
        maneLine: lerpColor(mane, contrastingColor(mane, [coat, ink, pale], 1.5), 0.5),
        horn,
        hornLine: lerpColor(horn, ink, 0.5),
        mouth: contrastingColor(coat, [lerpColor(ink, coat, 0.15), lerpColor(coat, pale, 0.4), pale], 1.6),
        tongue: contrastingColor(ink, [fire === coat ? accent : fire, pale], 1.6),
        tooth: pale,
        iris: gold === coat ? accent : gold,
        ink,
        gap: bg,
        thin,
      };
      ctx.save();
      ctx.translate(x, y);
      ctx.scale(flip, 1);

      const tilt = Math.max(-0.35, Math.min(0.35, body.angle[SAMPLES - 2] * 0.4));
      const legs = [0.3, 0.42, 0.68, 0.8].map((u) => ({ u, turn: random(), bend: random() < 0.5 ? 1 : -1, grip: random() }));
      drawBody(ctx, body, look);
      for (const { u, turn, bend, grip } of legs) {
          const j = Math.round(u * SAMPLES);
          ctx.save();
          ctx.translate(body.x[j] + body.nx[j] * body.w[j] * 0.12, body.y[j] + body.ny[j] * body.w[j] * 0.12);
          ctx.rotate(body.angle[j] + Math.PI / 2 - (turn - 0.3) * 1.1);
          drawLeg(ctx, look, 0.2 + 0.035 * bodyWidth, bend, grip);
          ctx.restore();
      }

      // The pearl floats ahead of the open mouth
      const head = { x: body.x[SAMPLES], y: body.y[SAMPLES] };
      const pearl = { x: head.x + 0.62 + random() * 0.05, y: head.y + (random() - 0.5) * 0.2 };
      ctx.save();
      ctx.translate(pearl.x, pearl.y);
      ctx.rotate(Math.PI + (random() - 0.5) * 0.7);
      ctx.scale(0.052, 0.052);
      const ember = contrastingColor(bg, [fire === coat ? accent : fire, accent], 1.5);
      const orb = contrastingColor(bg, [gold === ember ? accent : gold, gold, ink, pale], 1.5);
      drawPearl(ctx, orb, ember, lerpColor(ember, orb, 0.6), contrastingColor(orb, [lerpColor(orb, pale, 0.7), ink], 1.3), bg, thin / 0.052);
      ctx.restore();

      ctx.translate(head.x, head.y);
      ctx.rotate(tilt);
      ctx.scale(HEAD, HEAD);
      drawHead(ctx, look, random);
      ctx.restore();

      // Clouds in front: the body dives behind them and comes out again
      for (const [i, u] of [0.17, 0.56, 0.9].entries()) {
        const own = place(7, col, row, i);
        const [du, off, size] = [own(), own(), own()];
        const j = Math.round((u + (du - 0.5) * 0.06) * SAMPLES);
        if (i === 2 || (i === 0 && clouds < 0.5)) continue;
        puff(
          x + flip * (body.x[j] - body.nx[j] * 0.03),
          y + body.y[j] + (off - 0.3) * 0.05,
          (0.1 + size * 0.035) * (0.65 + 0.6 * clouds),
          own,
        );
      }
    }

    // Banks of cloud where four dragons meet
    for (const { col, row, x, y } of cells) {
      const random = place(8, col, row);
      const [dx, dy, size] = [random(), random(), random()];
      puff(x + CELL_X * 0.5 + (dx - 0.5) * 0.2, y + CELL_Y * (0.5 - 0.02) + (dy - 0.5) * 0.12, (0.15 + size * 0.05) * (0.5 + 0.6 * clouds), random);
    }
    ctx.restore();
  },
};
