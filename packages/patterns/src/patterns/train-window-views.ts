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
  { type: 'slider', key: 'windowSize', label: 'Window Size', min: 0.8, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'journey', label: 'Journey Pace', min: 0.3, max: 1, step: 0.05, defaultValue: 0.85 },
  { type: 'slider', key: 'passengers', label: 'Passengers', min: 0.2, max: 1, step: 0.05, defaultValue: 0.7 },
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

function rect(ctx: Ctx, color: string, x: number, y: number, w: number, h: number, r: number | number[] = 0) {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
  ctx.fill();
}

function disc(ctx: Ctx, color: string, x: number, y: number, rx: number, ry = rx) {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.ellipse(x, y, rx, ry, 0, 0, TAU);
  ctx.fill();
}

/** Colours that every view can use. */
interface Tones {
  pale: string;
  ink: string;
  blue: string;
  leaf: string;
  warm: string;
  red: string;
  colors: readonly string[];
}

/** One window: its place, the horizon that all windows of a carriage share, and the far hills. */
interface View {
  left: number;
  right: number;
  top: number;
  bottom: number;
  horizon: number;
  ridge: (x: number) => number;
  own: readonly number[];
  px: number;
}

const VIEWS = ['sea', 'field', 'tunnel', 'town', 'snow', 'sunset', 'rain', 'forest'] as const;

function drawView(ctx: Ctx, kind: (typeof VIEWS)[number], view: View, { pale, ink, blue, leaf, warm, red, colors }: Tones, spread: (index: number) => readonly number[]) {
  const { left, right, top, bottom, horizon, ridge, own, px } = view;
  const [w, h] = [right - left, bottom - top];
  const fill = (color: string, y0 = top, y1 = bottom) => {
    ctx.fillStyle = color;
    ctx.fillRect(left - 0.01, y0, w + 0.02, y1 - y0);
  };
  const hills = (color: string, lift: number, sink = 0) => {
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.moveTo(left - 0.02, bottom + 0.02);
    for (let i = 0; i <= 24; i++) {
      const x = mix(left - 0.02, right + 0.02, i / 24);
      ctx.lineTo(x, horizon + sink - ridge(x) * lift);
    }
    ctx.lineTo(right + 0.02, bottom + 0.02);
    ctx.fill();
  };
  const hair = Math.max(px, 0.0035);
  const night = lerpColor(ink, blue, 0.3);
  const day = lerpColor(pale, blue, 0.24);
  const pine = (x: number, y: number, s: number, color: string, snow: string | null) => {
    for (const [a, b, half] of [[-1, -0.52, 0.2], [-0.74, -0.22, 0.29], [-0.46, 0, 0.36]] as const) {
      poly(ctx, color, [[x, y + a * s], [x + half * s, y + b * s], [x - half * s, y + b * s]]);
      if (snow) poly(ctx, snow, [[x, y + a * s], [x + half * 0.5 * s, y + mix(a, b, 0.5) * s], [x + half * 0.1 * s, y + mix(a, b, 0.38) * s], [x - half * 0.5 * s, y + mix(a, b, 0.5) * s]]);
    }
  };
  const tree = (x: number, y: number, s: number, crown: string, trunk: string) => {
    rect(ctx, trunk, x - s * 0.05, y - s * 0.5, s * 0.1, s * 0.5);
    disc(ctx, crown, x, y - s * 0.66, s * 0.3, s * 0.36);
  };
  const cloud = (x: number, y: number, s: number, color: string) => {
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.roundRect(x - s, y - s * 0.14, s * 2, s * 0.3, s * 0.15);
    ctx.roundRect(x - s * 0.55, y - s * 0.44, s * 0.95, s * 0.5, s * 0.25);
    ctx.fill();
  };
  const at = (t: number) => mix(left, right, t);

  if (kind === 'sea') {
    fill(day);
    disc(ctx, warm, at(mix(0.3, 0.75, own[0])), top + h * 0.24, h * 0.1);
    cloud(at(own[1]), top + h * mix(0.12, 0.3, own[2]), w * 0.12, pale);
    hills(lerpColor(day, leaf, 0.45), 0.34);
    fill(blue, horizon);
    const foam = lerpColor(blue, pale, 0.6);
    ctx.lineCap = 'round';
    for (let row = 0; row < 5; row++) {
      const y = horizon + (bottom - horizon) * (0.14 + row * 0.19);
      for (let i = 0; i < 4; i++) {
        const mine = spread(row * 4 + i);
        const x = at((i + mine[0]) / 4);
        line(ctx, foam, hair * mix(1, 1.8, row / 4), [[x, y], [x + w * mix(0.05, 0.12, mine[1]), y]]);
      }
    }
    const [x, y, s] = [at(mix(0.32, 0.68, own[3])), horizon + (bottom - horizon) * 0.3, h * 0.3];
    poly(ctx, pale, [[x + s * 0.03, y - s * 0.88], [x + s * 0.42, y - s * 0.2], [x + s * 0.03, y - s * 0.2]]);
    poly(ctx, red, [[x - s * 0.03, y - s * 0.75], [x - s * 0.32, y - s * 0.2], [x - s * 0.03, y - s * 0.2]]);
    poly(ctx, lerpColor(ink, blue, 0.12), [[x - s * 0.44, y - s * 0.15], [x + s * 0.5, y - s * 0.15], [x + s * 0.3, y + s * 0.06], [x - s * 0.28, y + s * 0.06]]);
  } else if (kind === 'field') {
    fill(day);
    cloud(at(mix(0.1, 0.45, own[0])), top + h * 0.2, w * 0.13, pale);
    cloud(at(mix(0.6, 0.95, own[1])), top + h * 0.33, w * 0.09, pale);
    hills(lerpColor(day, leaf, 0.42), 1);
    const crop = lerpColor(leaf, pale, 0.2);
    fill(crop, horizon);
    const focus = at(mix(0.3, 0.7, own[2]));
    for (let i = -9; i <= 9; i++) poly(ctx, i % 2 ? lerpColor(warm, pale, 0.12) : lerpColor(leaf, ink, 0.1), [[focus + i * w * 0.022, horizon], [focus + (i + 1) * w * 0.022, horizon], [focus + (i + 1) * w * 0.17, bottom], [focus + i * w * 0.17, bottom]]);
    const x = at(own[3] < 0.5 ? 0.28 : 0.7);
    const s = h * 0.2;
    rect(ctx, red, x - s * 0.5, horizon - s * 0.55, s, s * 0.6);
    poly(ctx, ink, [[x - s * 0.62, horizon - s * 0.5], [x - s * 0.3, horizon - s * 0.95], [x + s * 0.3, horizon - s * 0.95], [x + s * 0.62, horizon - s * 0.5]]);
    rect(ctx, pale, x - s * 0.13, horizon - s * 0.32, s * 0.26, s * 0.37);
    for (const [t, size] of [[0.12, 0.24], [0.5, 0.17], [0.86, 0.28]] as const) if (Math.abs(at(t) - x) > s * 0.7) tree(at(t), horizon + h * 0.03, h * size * 1.3, lerpColor(leaf, ink, 0.22), ink);
  } else if (kind === 'tunnel') {
    const dark = lerpColor(ink, pale, 0.05);
    fill(dark);
    const wall = lerpColor(ink, pale, 0.14);
    for (let row = 0; row < 7; row++) {
      const y = top + (row / 7) * h;
      ctx.fillStyle = wall;
      ctx.fillRect(left, y, w, hair);
      for (let i = 0; i < 6; i++) ctx.fillRect(at((i + (row % 2) * 0.5) / 6), y, hair, h / 7);
    }
    fill(lerpColor(ink, pale, 0.26), horizon - h * 0.012, horizon + h * 0.012);
    // Lamps rush by and leave a trail of light.
    for (let i = 0; i < 3; i++) {
      const [x, y] = [at((i + 0.3 + own[1] * 0.3) / 3), top + h * 0.3];
      poly(ctx, withAlpha(warm, 0.22), [[x, y], [x + w * 0.16, bottom], [x - w * 0.16, bottom]]);
      poly(ctx, lerpColor(dark, warm, 0.55), [[x, y - h * 0.028], [x + w * 0.24, y - h * 0.008], [x + w * 0.24, y + h * 0.008], [x, y + h * 0.028]]);
      disc(ctx, lerpColor(warm, pale, 0.5), x, y, h * 0.045);
    }
  } else if (kind === 'town') {
    fill(night);
    disc(ctx, lerpColor(pale, warm, 0.2), at(mix(0.2, 0.8, own[0])), top + h * 0.2, h * 0.09);
    disc(ctx, night, at(mix(0.2, 0.8, own[0])) + h * 0.045, top + h * 0.175, h * 0.078);
    for (let i = 0; i < 12; i++) {
      const mine = spread(i);
      disc(ctx, pale, at(mine[0]), mix(top, horizon - h * 0.12, mine[1]), Math.max(px * 0.7, h * 0.007));
    }
    hills(lerpColor(night, blue, 0.35), 0.8);
    fill(lerpColor(night, ink, 0.55), horizon);
    const count = 9;
    for (let i = 0; i < count; i++) {
      const mine = spread(20 + i);
      const [x, wide, tall] = [at((i + mine[0] * 0.3) / count), (w / count) * mix(0.8, 1.15, mine[1]), h * mix(0.16, 0.46, mine[2])];
      const color = lerpColor(night, pick(colors, mine[3]), 0.32);
      ctx.fillStyle = color;
      ctx.fillRect(x, horizon + h * 0.05 - tall, wide, tall + h * 0.02);
      if (mine[4] < 0.35) poly(ctx, color, [[x, horizon + h * 0.055 - tall], [x + wide / 2, horizon - tall - h * 0.05], [x + wide, horizon + h * 0.055 - tall]]);
      ctx.fillStyle = lerpColor(warm, pale, 0.35);
      const cell = h * 0.052;
      const across = Math.max(1, Math.floor(wide / cell));
      for (let r = 0; r < Math.floor(tall / cell) - 1; r++) for (let c = 0; c < across; c++) if ((mine[5] * 91 + r * 5.3 + c * 3.7) % 1 < 0.6) ctx.fillRect(x + (c + 0.28) * (wide / across), horizon + h * 0.05 - tall + (r + 0.6) * cell, cell * 0.42, cell * 0.5);
    }
    ctx.fillStyle = withAlpha(lerpColor(warm, pale, 0.3), 0.55);
    for (let i = 0; i < 8; i++) ctx.fillRect(at(spread(40 + i)[0]), horizon + (bottom - horizon) * mix(0.3, 0.85, spread(40 + i)[1]), w * 0.07, hair * 1.4);
  } else if (kind === 'snow') {
    const sky = lerpColor(pale, blue, 0.42);
    fill(sky);
    const rock = lerpColor(blue, ink, 0.18);
    for (const [t, tall, half] of [[mix(0.05, 0.25, own[0]), 0.34, 0.3], [mix(0.75, 0.95, own[1]), 0.38, 0.32], [mix(0.42, 0.6, own[2]), 0.5, 0.36]] as const) {
      const [x, y] = [at(t), horizon - tall * h];
      poly(ctx, lerpColor(rock, sky, 0.3), [[x, y], [x + half * w, horizon + 0.01], [x - half * w, horizon + 0.01]]);
      poly(ctx, lerpColor(rock, sky, 0.05), [[x, y], [x + half * w * 0.12, mix(y, horizon, 0.45)], [x - half * w * 0.06, horizon + 0.01], [x - half * w, horizon + 0.01]]);
      poly(ctx, pale, [[x, y], [x + half * w * 0.42, mix(y, horizon, 0.42)], [x + half * w * 0.2, mix(y, horizon, 0.34)], [x + half * w * 0.04, mix(y, horizon, 0.52)], [x - half * w * 0.14, mix(y, horizon, 0.32)], [x - half * w * 0.36, mix(y, horizon, 0.36)]]);
    }
    fill(pale, horizon);
    poly(ctx, lerpColor(pale, blue, 0.2), [[left, bottom - h * 0.12], [at(0.4), horizon + h * 0.1], [right, bottom - h * 0.2], [right, bottom], [left, bottom]]);
    for (let i = 0; i < 6; i++) pine(at((i + spread(i)[0]) / 6), horizon + h * mix(0.05, 0.3, spread(i)[1]), h * mix(0.18, 0.34, spread(i)[1]), lerpColor(leaf, ink, 0.35), pale);
    for (let i = 0; i < 26; i++) disc(ctx, pale, at(spread(60 + i)[0]), mix(top, bottom, spread(60 + i)[1]), h * mix(0.006, 0.014, spread(60 + i)[2]));
  } else if (kind === 'sunset') {
    const sky = lerpColor(pale, red, 0.42);
    fill(sky);
    const x = at(mix(0.3, 0.7, own[0]));
    disc(ctx, lerpColor(sky, warm, 0.4), x, horizon - h * 0.06, h * 0.3);
    disc(ctx, warm, x, horizon - h * 0.06, h * 0.21);
    for (const [t, y] of [[own[1], 0.14], [own[2], 0.3]] as const) rect(ctx, lerpColor(sky, red, 0.4), at(t) - w * 0.16, top + h * y, w * 0.32, h * 0.03, h * 0.015);
    hills(lerpColor(red, ink, 0.32), 0.85);
    fill(lerpColor(red, ink, 0.58), horizon);
    hills(lerpColor(red, ink, 0.72), -0.5, h * 0.16);
    ctx.lineCap = 'round';
    for (let i = 0; i < 3; i++) {
      const [bx, by, s] = [at(mix(0.15, 0.85, spread(i)[0])), top + h * mix(0.12, 0.42, spread(i)[1]), h * 0.045];
      line(ctx, ink, hair * 1.3, [[bx - s, by - s * 0.5], [bx, by], [bx + s, by - s * 0.5]]);
    }
    for (const t of [0.12, 0.84]) tree(at(t), horizon + h * 0.12, h * 0.38, lerpColor(red, ink, 0.8), lerpColor(red, ink, 0.8));
  } else if (kind === 'rain') {
    const sky = lerpColor(lerpColor(pale, blue, 0.5), ink, 0.12);
    fill(sky);
    cloud(at(0.22), top + h * 0.08, w * 0.3, lerpColor(sky, ink, 0.25));
    cloud(at(0.75), top + h * 0.13, w * 0.33, lerpColor(sky, ink, 0.34));
    hills(lerpColor(lerpColor(sky, leaf, 0.35), ink, 0.12), 0.9);
    fill(lerpColor(lerpColor(leaf, blue, 0.35), ink, 0.25), horizon);
    for (let i = 0; i < 6; i++) tree(at((i + 0.2 + spread(i)[0] * 0.6) / 6), horizon + h * mix(0.02, 0.2, spread(i)[1]), h * mix(0.22, 0.4, spread(i)[1]), lerpColor(leaf, ink, mix(0.2, 0.4, spread(i)[2])), ink);
    ctx.lineCap = 'round';
    const drop = lerpColor(sky, pale, 0.75);
    for (let i = 0; i < 26; i++) {
      const [x, y, s] = [at(spread(30 + i)[0]), mix(top, bottom, spread(30 + i)[1]), h * mix(0.05, 0.1, spread(30 + i)[2])];
      line(ctx, drop, hair, [[x, y], [x - s * 0.5, y + s]]);
    }
  } else {
    const sky = lerpColor(pale, leaf, 0.2);
    fill(sky);
    hills(lerpColor(sky, leaf, 0.35), 0.9);
    fill(lerpColor(leaf, ink, 0.24), horizon);
    for (const [row, tone] of [[0, 0.62], [1, 0.95]] as const) {
      const count = row === 0 ? 9 : 5;
      for (let i = 0; i < count; i++) {
        const mine = spread(row * 10 + i);
        const s = h * (row === 0 ? mix(0.36, 0.52, mine[1]) : mix(0.62, 0.86, mine[1]));
        pine(at((i + mine[0]) / count), horizon + h * (row === 0 ? 0.05 : 0.26), s, lerpColor(sky, lerpColor(leaf, ink, 0.12 + mine[2] * 0.25), tone), null);
      }
    }
    const [x, y, s] = [at(mix(0.35, 0.65, own[0])), bottom - h * 0.07, h * 0.2];
    const coat = lerpColor(warm, ink, 0.28);
    // A deer looks up at the train.
    ctx.lineCap = 'round';
    for (const leg of [-0.32, -0.2, 0.2, 0.3]) line(ctx, coat, s * 0.07, [[x + leg * s, y - s * 0.4], [x + leg * s, y + s * 0.1]]);
    disc(ctx, coat, x, y - s * 0.5, s * 0.42, s * 0.2);
    line(ctx, coat, s * 0.17, [[x + s * 0.3, y - s * 0.55], [x + s * 0.44, y - s * 0.95]]);
    disc(ctx, coat, x + s * 0.52, y - s * 0.98, s * 0.17, s * 0.1);
    line(ctx, coat, s * 0.045, [[x + s * 0.4, y - s * 1.05], [x + s * 0.34, y - s * 1.36], [x + s * 0.22, y - s * 1.46]]);
    line(ctx, coat, s * 0.045, [[x + s * 0.46, y - s * 1.05], [x + s * 0.52, y - s * 1.36], [x + s * 0.64, y - s * 1.44]]);
  }
}

// ── Travellers: seated at the origin, facing right, one unit from hip to crown ─

interface Look {
  skin: string;
  hair: string;
  coat: string;
  sleeve: string;
  legs: string;
  shoe: string;
  extra: string;
  pale: string;
  ink: string;
}

function drawTraveller(ctx: Ctx, pose: number, style: number, { skin, hair, coat, sleeve, legs, shoe, extra, pale, ink }: Look, fine: boolean) {
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  line(ctx, legs, 0.17, [[0.04, -0.06], [0.48, -0.08], [0.5, 0.4]]);
  line(ctx, shoe, 0.11, [[0.5, 0.45], [0.6, 0.46]]);
  poly(ctx, coat, [[-0.13, 0.02], [-0.17, -0.36], [-0.12, -0.56], [0, -0.62], [0.13, -0.56], [0.2, -0.3], [0.2, 0.02]]);
  const asleep = pose === 2;
  const [hx, hy, r] = asleep ? [-0.02, -0.79, 0.16] : [0.06, -0.81, 0.16];
  line(ctx, skin, 0.1, [[0.01, -0.58], [hx - 0.01, hy + 0.06]]);
  ctx.save();
  ctx.translate(hx, hy);
  ctx.rotate(asleep ? -0.32 : pose === 0 || pose === 4 ? 0.2 : 0);
  // Hair behind the face.
  if (style < 0.28) rect(ctx, hair, -r * 1.12, -r * 0.7, r * 1.15, r * 2.5, r * 0.5);
  else if (style < 0.46) disc(ctx, hair, -r * 1.08, -r * 0.62, r * 0.48);
  disc(ctx, skin, 0, 0, r, r * 1.05);
  poly(ctx, skin, [[r * 0.86, -r * 0.22], [r * 1.26, r * 0.2], [r * 0.84, r * 0.3]]);
  ctx.fillStyle = hair;
  ctx.beginPath();
  ctx.arc(-r * 0.05, -r * 0.08, r * 1.12, Math.PI * 0.72, Math.PI * 1.82);
  ctx.quadraticCurveTo(r * 0.28, -r * 0.5, -r * 0.18, -r * 0.1);
  ctx.quadraticCurveTo(-r * 0.4, r * 0.5, -r * 0.7, r * 0.72);
  ctx.fill();
  if (fine) {
    disc(ctx, skin, -r * 0.22, r * 0.12, r * 0.2);
    if (asleep) line(ctx, ink, 0.014, [[r * 0.36, -r * 0.02], [r * 0.5, r * 0.06], [r * 0.66, -r * 0.02]]);
    else disc(ctx, ink, r * 0.54, -r * 0.06, r * 0.1, r * 0.13);
    line(ctx, ink, 0.014, [[r * 0.5, r * 0.52], [r * 0.72, r * 0.46]]);
  }
  if (style >= 0.46 && style < 0.64) {
    // A soft hat.
    ctx.fillStyle = extra;
    ctx.beginPath();
    ctx.arc(-r * 0.02, -r * 0.42, r * 0.98, Math.PI, TAU);
    ctx.fill();
    rect(ctx, extra, -r * 1.35, -r * 0.55, r * 2.75, r * 0.24, r * 0.12);
  } else if (style >= 0.64 && style < 0.76) {
    line(ctx, extra, 0.045, Array.from({ length: 9 }, (_, i): Dot => [-r * 0.2 + Math.cos(Math.PI * (1 + i / 8)) * r * 1.02, -r * 0.1 + Math.sin(Math.PI * (1 + i / 8)) * r * 1.14]));
    disc(ctx, extra, -r * 0.2, r * 0.1, r * 0.32, r * 0.4);
  }
  ctx.restore();

  const arm = (elbow: Dot, hand: Dot) => {
    line(ctx, sleeve, 0.125, [[0, -0.47], elbow, [mix(elbow[0], hand[0], 0.8), mix(elbow[1], hand[1], 0.8)]]);
    disc(ctx, skin, hand[0], hand[1], 0.06);
  };
  if (pose === 0) {
    // Reading a book.
    poly(ctx, extra, [[0.36, -0.3], [0.56, -0.56], [0.62, -0.53], [0.44, -0.24]]);
    poly(ctx, pale, [[0.32, -0.33], [0.5, -0.59], [0.55, -0.56], [0.37, -0.29]]);
    arm([0.13, -0.2], [0.38, -0.27]);
  } else if (pose === 1) {
    // Drinking something warm.
    rect(ctx, pale, 0.28, -0.76, 0.13, 0.14, [0.01, 0.01, 0.045, 0.045]);
    arm([0.2, -0.32], [0.29, -0.64]);
  } else if (pose === 2) {
    arm([0.12, -0.16], [0.34, -0.14]);
  } else if (pose === 3) {
    // The chin rests on a hand.
    arm([0.3, -0.27], [0.19, -0.66]);
  } else {
    rect(ctx, ink, 0.36, -0.5, 0.045, 0.16, 0.015);
    arm([0.14, -0.2], [0.35, -0.38]);
  }
}

function drawCat(ctx: Ctx, coat: string, shade: string, ink: string) {
  ctx.lineCap = 'round';
  ctx.strokeStyle = coat;
  ctx.lineWidth = 0.08;
  ctx.beginPath();
  ctx.moveTo(-0.1, -0.05);
  ctx.quadraticCurveTo(-0.34, 0.02, -0.26, -0.24);
  ctx.stroke();
  poly(ctx, coat, [[-0.14, 0.01], [-0.12, -0.2], [0.02, -0.38], [0.14, -0.34], [0.17, 0.01]]);
  disc(ctx, coat, -0.02, -0.1, 0.16, 0.12);
  disc(ctx, coat, 0.1, -0.44, 0.115, 0.1);
  poly(ctx, coat, [[0.01, -0.46], [0.02, -0.6], [0.1, -0.52]]);
  poly(ctx, coat, [[0.1, -0.52], [0.18, -0.6], [0.2, -0.46]]);
  for (const y of [-0.3, -0.22, -0.14]) line(ctx, shade, 0.028, [[-0.09, y + 0.06], [0, y]]);
  for (const x of [0.09, 0.17]) disc(ctx, ink, x, -0.45, 0.016);
}

// ── Things on the table and in the rack: they stand on the origin ────────────

function drawTableThing(ctx: Ctx, kind: number, { pale, ink, leaf, warm }: Tones, color: string) {
  if (kind < 0.3) {
    // A teapot.
    disc(ctx, color, 0, -0.024, 0.027, 0.024);
    poly(ctx, color, [[0.018, -0.026], [0.05, -0.044], [0.046, -0.034], [0.02, -0.01]]);
    disc(ctx, color, 0, -0.051, 0.007);
    ctx.strokeStyle = color;
    ctx.lineWidth = 0.007;
    ctx.beginPath();
    ctx.arc(-0.027, -0.026, 0.013, 0, TAU);
    ctx.stroke();
  } else if (kind < 0.55) {
    // A small vase with flowers.
    ctx.lineCap = 'round';
    for (const [x, y] of [[-0.02, -0.075], [0.003, -0.088], [0.022, -0.07]] as const) {
      line(ctx, leaf, 0.005, [[0, -0.03], [x, y]]);
      disc(ctx, x === 0.003 ? warm : color, x, y, 0.0125);
      disc(ctx, pale, x, y, 0.0045);
    }
    rect(ctx, pale, -0.013, -0.036, 0.026, 0.036, 0.007);
  } else if (kind < 0.78) {
    // Books.
    rect(ctx, color, -0.036, -0.014, 0.072, 0.014, 0.003);
    rect(ctx, warm, -0.03, -0.027, 0.062, 0.013, 0.003);
    rect(ctx, ink, -0.033, -0.038, 0.056, 0.011, 0.003);
  } else {
    // A picnic of fruit in a bowl.
    for (const [x, tone] of [[-0.018, color], [0.002, warm], [0.02, color]] as const) disc(ctx, tone, x, -0.032, 0.0135);
    ctx.fillStyle = pale;
    ctx.beginPath();
    ctx.arc(0, -0.026, 0.036, 0, Math.PI);
    ctx.fill();
    rect(ctx, pale, -0.014, -0.004, 0.028, 0.006);
  }
}

function drawLuggage(ctx: Ctx, kind: number, body: string, trim: string, ink: string) {
  if (kind < 0.42) {
    // A suitcase with straps.
    line(ctx, ink, 0.009, [[-0.025, -0.1], [-0.025, -0.118], [0.025, -0.118], [0.025, -0.1]]);
    rect(ctx, body, -0.085, -0.104, 0.17, 0.104, 0.014);
    for (const x of [-0.055, 0.037]) rect(ctx, trim, x, -0.104, 0.018, 0.104);
    for (const [x, y] of [[-0.085, -0.104], [0.068, -0.104], [-0.085, -0.018], [0.068, -0.018]] as const) rect(ctx, trim, x, y, 0.017, 0.018, 0.005);
  } else if (kind < 0.66) {
    // A rucksack with a pocket and a rolled mat.
    line(ctx, ink, 0.008, [[-0.014, -0.112], [-0.014, -0.126], [0.014, -0.126], [0.014, -0.112]]);
    rect(ctx, body, -0.05, -0.116, 0.1, 0.116, [0.045, 0.045, 0.014, 0.014]);
    rect(ctx, trim, -0.052, -0.074, 0.104, 0.012, 0.004);
    rect(ctx, trim, -0.032, -0.048, 0.064, 0.036, 0.01);
    disc(ctx, trim, 0.072, -0.022, 0.022);
    disc(ctx, body, 0.072, -0.022, 0.009);
  } else if (kind < 0.84) {
    // A round hat box.
    rect(ctx, body, -0.058, -0.078, 0.116, 0.078, 0.008);
    rect(ctx, trim, -0.064, -0.09, 0.128, 0.024, 0.008);
    rect(ctx, trim, -0.008, -0.078, 0.016, 0.078);
  } else {
    // A long bag.
    rect(ctx, body, -0.1, -0.07, 0.2, 0.07, 0.034);
    for (const x of [-0.05, 0.035]) rect(ctx, trim, x, -0.07, 0.015, 0.07);
    line(ctx, trim, 0.008, [[-0.042, -0.066], [-0.02, -0.092], [0.02, -0.092], [0.042, -0.066]]);
  }
}

// scheme-mode: semantic — walls, seats and curtains in foreground colours, the views as mixes of sky, leaf and light tones from the palette
export const trainWindowViews: PatternGenerator = {
  name: 'train-window-views',
  displayName: 'Train Window Views',
  description:
    'Rounded train windows in a coloured carriage wall, each with its own moment of the journey: sea, fields, tunnel, town at night, snow, sunset, rain and forest, with seats, curtains, a cup and travellers.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const windowSize = getParam(options, paramDefs, 'windowSize');
    const journey = getParam(options, paramDefs, 'journey');
    const passengers = getParam(options, paramDefs, 'passengers');
    const granularity = getParam(options, paramDefs, 'granularity');

    const unit = Math.min(width, height) / granularity / 1.22;
    const px = 1 / unit;
    const place = forkPlaces(rand);
    const scene = rolls(forkRand(rand), 8);

    // ── Colours ──
    const all = [bg, ...fgColors].sort((p, q) => contrastRatio(q, '#000000') - contrastRatio(p, '#000000'));
    const [pale, ink] = [all[0], all[all.length - 1]];
    const pool = fgColors.filter((color) => contrastRatio(color, pale) >= 1.3 && contrastRatio(color, ink) >= 1.3);
    const single = pool.length < 2;
    const main = pool[0] ?? lerpColor(ink, pale, 0.4);
    const colors = single ? [main, lerpColor(main, pale, 0.35), lerpColor(main, ink, 0.4)] : pool;
    const tones: Tones = { pale, ink, blue: nearestHue(colors, 212), leaf: nearestHue(colors, 135), warm: nearestHue(colors, 44), red: nearestHue(colors, 10), colors };
    const chroma = (color: string) => Math.max(...hexToRgb(color)) - Math.min(...hexToRgb(color));
    const walls = [...colors].sort((p, q) => chroma(q) - chroma(p));
    const skins = hasWarmth([bg, ...fgColors]) ? ['#f2c8a2', '#d79a6b', '#9a6241', '#6b4430'] : [lerpColor(pale, main, 0.12), lerpColor(pale, main, 0.3)];
    const hairs = [ink, lerpColor(ink, tones.warm, 0.4), lerpColor(ink, tones.red, 0.35), lerpColor(pale, ink, 0.2)];

    // ── Carriages: one per row, all centred on the canvas ──
    const [wide, tall] = [0.52 * windowSize, 0.43 * windowSize];
    const bay = wide + 0.33;
    const [bottom, foot] = [0.14 + tall * 0.08, 0.31];
    const top = bottom - tall;
    const shelf = top - 0.062;
    const ceiling = shelf - 0.155;
    const ground = bottom + foot;
    const track = 0.1;
    const row = ground - ceiling + track;
    const [halfW, halfH] = [width / 2 / unit, height / 2 / unit];
    const wallAt = Math.floor(scene[0] * walls.length);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);

    for (let r = Math.floor((-halfH - ground - track) / row); r <= Math.ceil((halfH - ceiling) / row); r++) {
      const y = r * row;
      if (y + ground + track < -halfH || y + ceiling > halfH) continue;
      const own = rolls(place(1, r), 12);
      const wall = walls[(((wallAt + r) % walls.length) + walls.length) % walls.length];
      const others = withoutColor(colors, wall);
      const seat = pick(others, own[1]);
      const curtain = pick(withoutColor(others, seat), own[2]);
      const wallShade = lerpColor(wall, ink, 0.2);
      const wallLight = lerpColor(wall, pale, 0.22);
      const lead = (own[0] - 0.5) * (r === 0 ? 0.16 : bay);
      const horizon = bottom - tall * mix(0.36, 0.44, own[3]);
      const ridge = (x: number) => tall * (0.12 + 0.07 * Math.sin(x * 3.1 + own[4] * TAU) + 0.045 * Math.sin(x * 7.7 + own[5] * TAU));
      const order = VIEWS.map((kind, i) => ({ kind, key: rolls(place(2, r, i), 1)[0] }))
        .sort((p, q) => p.key - q.key)
        .map(({ kind }) => kind);
      const [x0, x1] = [-halfW - 0.05, halfW + 0.05];
      const band = (color: string, from: number, to: number) => {
        ctx.fillStyle = color;
        ctx.fillRect(x0, from, x1 - x0, to - from);
      };

      ctx.save();
      ctx.translate(0, y);
      band(wall, ceiling, ground);
      band(wallShade, bottom + 0.09, ground - 0.03);
      band(lerpColor(wall, pale, 0.72), bottom + 0.078, bottom + 0.092);
      band(wallShade, ceiling, ceiling + 0.018);
      // The floor, wheels and rails below it.
      band(bg, ground, ground + track + 0.01);
      const steel = contrastingColor(bg, [ink, pale], 3);
      band(steel, ground + track - 0.021, ground + track - 0.012);
      for (let i = Math.floor(x0 / 0.075); i <= Math.ceil(x1 / 0.075); i++) rect(ctx, lerpColor(steel, bg, 0.45), i * 0.075, ground + track - 0.012, 0.042, 0.014);
      const first = Math.floor((x0 - lead) / bay - 0.6);
      const last = Math.ceil((x1 - lead) / bay + 0.6);
      for (let i = first; i <= last; i++) {
        for (const dx of [-0.075, 0.075]) {
          const x = lead + (i + 0.5) * bay + dx;
          disc(ctx, steel, x, ground + track - 0.058, 0.042);
          disc(ctx, bg, x, ground + track - 0.058, 0.029);
          disc(ctx, steel, x, ground + track - 0.058, 0.013);
        }
      }
      band(steel, ground - 0.032, ground + 0.008);

      for (let i = first; i <= last; i++) {
        const center = lead + i * bay;
        if (center + bay * 0.75 < -halfW || center - bay * 0.75 > halfW) continue;
        const mine = rolls(place(3, r, i), 24);
        const [left, right] = [center - wide / 2, center + wide / 2];
        const frame = () => {
          ctx.beginPath();
          ctx.roundRect(left, top, wide, tall, 0.075);
        };

        // The view.
        const step = Math.floor(i * journey + mix(0.35, 0.65, own[6]));
        const kind = order[((step % order.length) + order.length) % order.length];
        ctx.save();
        frame();
        ctx.clip();
        drawView(ctx, kind, { left, right, top, bottom, horizon, ridge, own: mine, px }, tones, (index) => rolls(place(4, r, i, index), 6));
        ctx.restore();
        // A little light on the glass.
        ctx.save();
        frame();
        ctx.clip();
        poly(ctx, withAlpha(pale, 0.16), [[right - wide * 0.3, top], [right - wide * 0.18, top], [right - wide * 0.52, bottom], [right - wide * 0.64, bottom]]);
        ctx.restore();
        // Curtains or a blind.
        const folds = lerpColor(curtain, ink, 0.24);
        ctx.save();
        frame();
        ctx.clip();
        if (mine[10] < 0.8) {
          for (const way of [-1, 1] as const) {
            const edge = way < 0 ? left - 0.004 : right + 0.004;
            const at = (dx: number, t: number): Dot => [edge - way * dx, mix(top, bottom + 0.012, t)];
            const [a, b, c, d, e] = [at(0, 0), at(0.1, 0), at(0.045, 0.62), at(0.078, 1), at(0, 1)];
            ctx.fillStyle = curtain;
            ctx.beginPath();
            ctx.moveTo(...a);
            ctx.lineTo(...b);
            ctx.quadraticCurveTo(...at(0.095, 0.4), ...c);
            ctx.quadraticCurveTo(...at(0.058, 0.76), ...d);
            ctx.lineTo(...e);
            ctx.closePath();
            ctx.fill();
            ctx.lineCap = 'round';
            for (const dx of [0.03, 0.062]) {
              line(ctx, folds, 0.006, [at(dx, 0.04), at(dx * 0.72, 0.36), at(dx * 0.46, 0.6)]);
              line(ctx, folds, 0.006, [at(dx * 0.5, 0.68), at(dx * 0.86, 0.95)]);
            }
            const [tx, ty] = at(0.024, 0.625);
            rect(ctx, lerpColor(pale, curtain, 0.1), tx - 0.027, ty - 0.009, 0.054, 0.018, 0.009);
          }
        } else {
          const drop = tall * mix(0.14, 0.32, mine[11]);
          rect(ctx, curtain, left - 0.004, top - 0.006, wide + 0.008, drop, [0.07, 0.07, 0, 0]);
          for (let n = 1; n < 6; n += 2) {
            ctx.fillStyle = lerpColor(curtain, pale, 0.3);
            ctx.fillRect(left - 0.004, top - 0.006 + drop * (0.16 + n * 0.14), wide + 0.008, drop * 0.07);
          }
          rect(ctx, folds, left - 0.004, top - 0.012 + drop, wide + 0.008, 0.012, 0.004);
          disc(ctx, pale, center, top + drop + 0.014, 0.008);
        }
        ctx.restore();

        ctx.lineJoin = 'round';
        ctx.strokeStyle = wallShade;
        ctx.lineWidth = 0.05;
        frame();
        ctx.stroke();
        ctx.strokeStyle = lerpColor(pale, wall, 0.08);
        ctx.lineWidth = 0.03;
        frame();
        ctx.stroke();

        // The rack with bags above the window.
        rect(ctx, lerpColor(pale, ink, 0.2), left - 0.09, shelf, wide + 0.18, 0.012, 0.004);
        for (const x of [left - 0.05, right + 0.05]) poly(ctx, lerpColor(pale, ink, 0.34), [[x - 0.006, shelf + 0.01], [x + 0.006, shelf + 0.01], [x + 0.006, shelf + 0.045], [x - 0.006, shelf + 0.045]]);
        const places = Math.max(2, Math.floor((wide + 0.12) / 0.2));
        for (let n = 0; n < places; n++) {
          const bag = rolls(place(5, r, i, n), 5);
          if (bag[0] < 0.2) continue;
          const body = pick(withoutColor([...colors, pale], wall), bag[1]);
          ctx.save();
          ctx.translate(left - 0.03 + ((n + 0.5) / places) * (wide + 0.06) + (bag[2] - 0.5) * 0.03, shelf);
          ctx.scale(0.94, 0.94);
          drawLuggage(ctx, bag[3], body, contrastingColor(body, [pick(withoutColor(colors, body), bag[4]), pale, ink], 1.4), steel === ink ? ink : lerpColor(ink, pale, 0.4));
          ctx.restore();
        }

        // Something between the seats: a lamp or a coat.
        const pier = center + bay / 2;
        if (mine[12] < 0.55) {
          disc(ctx, withAlpha(lerpColor(tones.warm, pale, 0.5), 0.35), pier, top + 0.055, 0.06);
          rect(ctx, wallShade, pier - 0.006, top - 0.01, 0.012, 0.04);
          disc(ctx, lerpColor(tones.warm, pale, 0.55), pier, top + 0.055, 0.032);
          rect(ctx, lerpColor(ink, wall, 0.2), pier - 0.02, top + 0.02, 0.04, 0.012, 0.005);
        } else {
          const coat = pick(withoutColor(others, seat), mine[13]);
          const y0 = top + 0.03;
          disc(ctx, lerpColor(pale, ink, 0.2), pier, y0, 0.009);
          poly(ctx, coat, [[pier - 0.012, y0 + 0.004], [pier + 0.012, y0 + 0.004], [pier + 0.045, y0 + 0.045], [pier + 0.056, y0 + 0.2], [pier - 0.056, y0 + 0.2], [pier - 0.045, y0 + 0.045]]);
          ctx.lineCap = 'round';
          line(ctx, lerpColor(coat, ink, 0.3), 0.005, [[pier, y0 + 0.02], [pier, y0 + 0.19]]);
          if (mine[14] < 0.6) {
            const hat = lerpColor(pick(others, mine[15]), pale, 0.3);
            disc(ctx, hat, pier, y0 - 0.002, 0.052, 0.013);
            disc(ctx, hat, pier, y0 - 0.012, 0.028, 0.024);
          }
        }
        disc(ctx, wallLight, pier, bottom + 0.13, 0.008);

        // Two seats face each other, with travellers.
        const cushion = bottom + 0.165;
        for (const way of [1, -1] as const) {
          const guest = rolls(place(6, r, i, way), 12);
          ctx.save();
          ctx.translate(way > 0 ? left - 0.02 : right + 0.02, cushion);
          ctx.scale(way, 1);
          const seatShade = lerpColor(seat, ink, 0.26);
          rect(ctx, seatShade, -0.04, 0.03, 0.15, 0.075, 0.012);
          rect(ctx, seat, -0.105, -0.36, 0.075, 0.41, [0.036, 0.03, 0.01, 0.02]);
          rect(ctx, seatShade, -0.105, -0.36, 0.022, 0.41, [0.02, 0, 0, 0.02]);
          rect(ctx, pale, -0.088, -0.362, 0.062, 0.088, [0.03, 0.028, 0.006, 0.006]);
          rect(ctx, seat, -0.055, 0, 0.19, 0.048, 0.02);
          rect(ctx, lerpColor(seat, pale, 0.28), -0.03, 0.004, 0.155, 0.011, 0.005);
          if (guest[0] < passengers) {
            ctx.translate(0.012, 0);
            ctx.scale(0.3, 0.3);
            if (guest[1] < 0.13) {
              const coat = pick([pale, lerpColor(tones.warm, ink, 0.1), lerpColor(ink, pale, 0.18)], guest[2]);
              ctx.translate(0.1, 0);
              ctx.scale(1.25, 1.25);
              drawCat(ctx, coat, lerpColor(coat, ink, 0.3), ink);
            } else {
              const coat = pick(withoutColor(withoutColor([...colors, pale], seat), curtain), guest[2]);
              const look: Look = {
                skin: pick(skins, guest[3]),
                hair: pick(hairs, guest[4]),
                coat,
                sleeve: lerpColor(coat, ink, 0.15),
                legs: contrastingColor(coat, [lerpColor(ink, tones.blue, 0.35), pick(colors, guest[5]), pale], 1.4),
                shoe: ink,
                extra: contrastingColor(coat, [pick(colors, guest[6]), pale, ink], 1.35),
                pale,
                ink,
              };
              drawTraveller(ctx, Math.floor(guest[7] * 5), guest[8], look, 0.05 * 0.3 * unit > 2.2);
            }
          }
          ctx.restore();
          ctx.save();
          ctx.translate(way > 0 ? left - 0.02 : right + 0.02, cushion);
          ctx.scale(way, 1);
          rect(ctx, seatShade, -0.05, -0.075, 0.115, 0.02, 0.01);
          rect(ctx, seatShade, 0.038, -0.07, 0.016, 0.075, 0.004);
          ctx.restore();
        }

        // The table below the window.
        const [desk, reach] = [bottom + 0.05, Math.min(0.1, wide * 0.21)];
        const wood = lerpColor(pale, tones.warm, 0.3);
        poly(ctx, lerpColor(wood, ink, 0.4), [[center - 0.012, desk], [center + 0.012, desk], [center + 0.012, ground - 0.032], [center - 0.012, ground - 0.032]]);
        rect(ctx, wood, center - reach, desk, reach * 2, 0.022, 0.008);
        rect(ctx, lerpColor(wood, ink, 0.24), center - reach, desk + 0.013, reach * 2, 0.009, 0.004);
        const cupSide = mine[16] < 0.5 ? -1 : 1;
        ctx.save();
        ctx.translate(center + cupSide * reach * 0.5, desk);
        ctx.strokeStyle = pale;
        ctx.lineWidth = 0.007;
        ctx.beginPath();
        ctx.arc(cupSide * 0.024, -0.022, 0.011, 0, TAU);
        ctx.stroke();
        rect(ctx, pale, -0.022, -0.041, 0.044, 0.038, [0.003, 0.003, 0.014, 0.014]);
        rect(ctx, pick(withoutColor(colors, wall), mine[17]), -0.022, -0.029, 0.044, 0.01);
        rect(ctx, pale, -0.031, -0.006, 0.062, 0.006, 0.003);
        ctx.strokeStyle = withAlpha(pale, 0.85);
        ctx.lineWidth = Math.max(0.0055, px);
        ctx.lineCap = 'round';
        for (const dx of [-0.008, 0.008]) {
          ctx.beginPath();
          ctx.moveTo(dx, -0.052);
          ctx.bezierCurveTo(dx - 0.014, -0.066, dx + 0.014, -0.076, dx, -0.092);
          ctx.stroke();
        }
        ctx.restore();
        ctx.save();
        ctx.translate(center - cupSide * reach * 0.45, desk);
        drawTableThing(ctx, mine[18], tones, pick(withoutColor(colors, wall), mine[19]));
        ctx.restore();
      }
      ctx.restore();
    }
    ctx.restore();
  },
};
