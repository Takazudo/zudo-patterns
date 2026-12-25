import type { ParamDef, PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import {
  contrastRatio,
  getParam,
  getStaticParamKeys,
  hexToRgb,
  hslToRgb,
  lerpColor,
  randomizeDefaults,
  rgbToHex,
  rgbToHsl,
  withAlpha,
} from '@takazudo/zudo-patterns-sdk';
import {
  contrastingColor,
  forkPlaces,
  forkRand,
  hasWarmth,
  nearestHue,
  traceClosedPath,
  type Rand,
} from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'birdSize', label: 'Bird Size', min: 0.7, max: 1.4, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'crowding', label: 'Crowding', min: 0.3, max: 1, step: 0.05, defaultValue: 0.8 },
  { type: 'slider', key: 'surf', label: 'Surf (calm to stormy)', min: 0, max: 1, step: 0.05, defaultValue: 0.55 },
  granularityParam({ min: 0.7 }),
];

type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];

const TAU = Math.PI * 2;
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const between = (a: Dot, b: Dot, t: number): Dot => [mix(a[0], b[0], t), mix(a[1], b[1], t)];
const clamp = (value: number, low: number, high: number) => Math.max(low, Math.min(high, value));
const glow = (color: string) => contrastRatio(color, '#000000');

function rect(ctx: Ctx, color: string, x: number, y: number, w: number, h: number, r: number | number[] = 0) {
  ctx.fillStyle = color;
  ctx.beginPath();
  if (r === 0) ctx.rect(x, y, w, h);
  else ctx.roundRect(x, y, w, h, r);
  ctx.fill();
}

function disc(ctx: Ctx, color: string, x: number, y: number, rx: number, ry = rx, turn = 0) {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.ellipse(x, y, rx, ry, turn, 0, TAU);
  ctx.fill();
}

function poly(ctx: Ctx, color: string, points: readonly Dot[]) {
  ctx.fillStyle = color;
  ctx.beginPath();
  for (const [x, y] of points) ctx.lineTo(x, y);
  ctx.closePath();
  ctx.fill();
}

function line(ctx: Ctx, color: string, width: number, points: readonly Dot[], cap: CanvasLineCap = 'round') {
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.lineCap = cap;
  ctx.lineJoin = 'round';
  ctx.beginPath();
  for (const [x, y] of points) ctx.lineTo(x, y);
  ctx.stroke();
}

/** Smooth open path through all points. */
function traceCurve(ctx: Ctx, points: readonly Dot[]) {
  const last = points.length - 1;
  ctx.moveTo(points[0][0], points[0][1]);
  for (let i = 0; i < last; i++) {
    const [before, from, to, after] = [points[Math.max(0, i - 1)], points[i], points[i + 1], points[Math.min(last, i + 2)]];
    ctx.bezierCurveTo(
      from[0] + (to[0] - before[0]) / 6,
      from[1] + (to[1] - before[1]) / 6,
      to[0] - (after[0] - from[0]) / 6,
      to[1] - (after[1] - from[1]) / 6,
      to[0],
      to[1],
    );
  }
}

function curve(ctx: Ctx, color: string, width: number, points: readonly Dot[], cap: CanvasLineCap = 'round') {
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.lineCap = cap;
  ctx.lineJoin = 'round';
  ctx.beginPath();
  traceCurve(ctx, points);
  ctx.stroke();
}

/** Closed smooth shape through all points. */
function shape(ctx: Ctx, color: string, points: readonly Dot[]) {
  ctx.fillStyle = color;
  ctx.beginPath();
  traceClosedPath(ctx, points.map(([x, y]) => ({ x, y })));
  ctx.fill();
}

interface Tones {
  bg: string;
  /** Foregrounds that can be told apart from the background. */
  pool: string[];
  /** More than two usable foregrounds. */
  rich: boolean;
  night: boolean;
  ink: string;
  pale: string;
  /** Colours for clothes and things: with one foreground, its tints. */
  brights: string[];
  skins: string[];
  hairs: string[];
  /** The palette's colour closest to a hue. */
  hue: (degrees: number) => string;
}

function toneSet(bg: string, fgColors: readonly string[]): Tones {
  const visible = [...new Set(fgColors)].filter((color) => contrastRatio(color, bg) >= 1.3);
  const pool = visible.length > 0 ? visible : [contrastingColor(bg, [...fgColors, '#808080'], 1.5)];
  const palest = [bg, ...pool].reduce((best, color) => (glow(color) > glow(best) ? color : best));
  const darkest = [bg, ...pool].reduce((best, color) => (glow(color) < glow(best) ? color : best));
  const rich = pool.length > 2;
  const ink = lerpColor(darkest, '#000000', 0.2);
  const pale = lerpColor(palest, '#ffffff', 0.35);
  const natural = rich && hasWarmth([bg, ...fgColors]);
  return {
    bg,
    pool,
    rich,
    night: glow(bg) < 4.6,
    ink,
    pale,
    brights: rich ? pool : [pool[0], lerpColor(bg, pool[0], 0.55), pale],
    skins: natural
      ? ([[27, 66, 80], [25, 58, 68], [22, 48, 50], [18, 42, 34]] as const).map(([h, s, l]) => rgbToHex(...hslToRgb(h, s, l)))
      : rich
        ? [0.08, 0.26, 0.46, 0.66].map((share) => lerpColor(palest, darkest, share))
        : [pale, lerpColor(pale, ink, 0.8)],
    hairs: natural ? [ink, lerpColor(ink, nearestHue(pool, 25), 0.38), lerpColor(nearestHue(pool, 32), ink, 0.12), lerpColor(pale, ink, 0.25)] : [ink, lerpColor(ink, pale, 0.22)],
    hue: (degrees) => (rich ? nearestHue(pool, degrees) : pool[0]),
  };
}

/** Width of one block of rock, and where the sea begins below it. */
const BLOCK = 0.42;
const SEA = 0.35;

/** Colours of the birds; for a cast shadow all of them are the same. */
interface Plumage {
  white: string;
  black: string;
  grey: string;
  buff: string;
  orange: string;
  yellow: string;
  silver: string;
  down: string;
  egg: string;
  green: string;
}

type Bird = (ctx: Ctx, c: Plumage, own: Rand) => void;

/** All standing birds are about 1 tall, have their feet on y = 0 and face right. */
const feet = (ctx: Ctx, color: string, y = -0.12) => {
  for (const x of [-0.05, 0.07]) {
    line(ctx, color, 0.035, [[x, y], [x, -0.02]]);
    line(ctx, color, 0.045, [[x - 0.02, -0.018], [x + 0.08, -0.018]]);
  }
};

const littleFish = (ctx: Ctx, color: string, x: number, y: number, turn: number, size = 0.13) => {
  disc(ctx, color, x, y, size, size * 0.27, turn);
  const [dx, dy] = [Math.cos(turn), Math.sin(turn)];
  poly(ctx, color, [[x - dx * size * 0.8, y - dy * size * 0.8], [x - dx * size * 1.5 - dy * size * 0.4, y - dy * size * 1.5 + dx * size * 0.4], [x - dx * size * 1.5 + dy * size * 0.4, y - dy * size * 1.5 - dx * size * 0.4]]);
};

function puffinHead(ctx: Ctx, c: Plumage, x: number, y: number, turn: number, fish = false) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(turn);
  disc(ctx, c.black, 0, 0, 0.17, 0.165);
  disc(ctx, c.white, 0.055, 0.015, 0.115, 0.115);
  poly(ctx, c.grey, [[0.12, -0.1], [0.2, -0.085], [0.2, 0.08], [0.12, 0.1]]);
  poly(ctx, c.orange, [[0.19, -0.09], [0.29, -0.05], [0.36, 0.035], [0.27, 0.07], [0.19, 0.085]]);
  line(ctx, c.yellow, 0.018, [[0.195, -0.08], [0.195, 0.08]], 'butt');
  poly(ctx, c.black, [[0.045, 0.015], [0.09, -0.055], [0.135, 0.015]]);
  disc(ctx, c.white, 0.09, -0.012, 0.012);
  if (fish) for (const [dx, turnBy] of [[0.24, 1.9], [0.29, 1.45], [0.33, 1.15], [0.27, 1.65]]) littleFish(ctx, c.silver, dx + Math.cos(turnBy) * 0.07, 0.05 + Math.sin(turnBy) * 0.09, turnBy + Math.PI, 0.085);
  ctx.restore();
}

function puffinBody(ctx: Ctx, c: Plumage) {
  poly(ctx, c.black, [[-0.14, -0.2], [-0.33, -0.05], [-0.06, -0.09]]);
  shape(ctx, c.black, [[-0.08, -0.08], [-0.26, -0.3], [-0.23, -0.58], [-0.08, -0.74], [0.13, -0.74], [0.21, -0.5], [0.19, -0.2], [0.08, -0.08]]);
  shape(ctx, c.white, [[0.0, -0.09], [-0.09, -0.3], [-0.02, -0.55], [0.15, -0.6], [0.23, -0.42], [0.2, -0.18], [0.1, -0.09]]);
}

const puffin =
  (pose: 'stand' | 'fish' | 'bow' | 'flap' | 'nap'): Bird =>
  (ctx, c) => {
    feet(ctx, c.orange);
    if (pose === 'flap') {
      shape(ctx, c.black, [[-0.12, -0.6], [-0.4, -0.86], [-0.62, -1.16], [-0.34, -1.06], [-0.04, -0.74]]);
      puffinBody(ctx, c);
      shape(ctx, lerpColor(c.black, c.grey, 0.3), [[0.02, -0.6], [0.22, -0.9], [0.5, -1.14], [0.4, -0.82], [0.14, -0.52]]);
      puffinHead(ctx, c, 0.04, -0.86, -0.15);
      return;
    }
    puffinBody(ctx, c);
    curve(ctx, lerpColor(c.black, c.grey, 0.35), 0.02, [[-0.16, -0.6], [-0.18, -0.35], [-0.08, -0.16]]);
    if (pose === 'nap') puffinHead(ctx, c, 0.0, -0.76, 0.5);
    else puffinHead(ctx, c, pose === 'bow' ? 0.12 : 0.04, pose === 'bow' ? -0.8 : -0.86, pose === 'bow' ? 0.3 : 0, pose === 'fish');
  };

const kissing: Bird = (ctx, c, own) => {
  for (const side of [-1, 1]) {
    ctx.save();
    ctx.translate(side * 0.38, 0);
    ctx.scale(-side, 1);
    puffin('bow')(ctx, c, own);
    ctx.restore();
  }
};

/** Puffin that looks out of its burrow. */
const burrow: Bird = (ctx, c) => {
  shape(ctx, c.green, [[-0.66, 0.06], [-0.5, -0.36], [-0.1, -0.6], [0.34, -0.5], [0.6, -0.16], [0.68, 0.06]]);
  disc(ctx, c.black, 0, -0.2, 0.36, 0.29);
  ctx.save();
  ctx.beginPath();
  ctx.ellipse(0, -0.2, 0.5, 0.29, 0, Math.PI, 0);
  ctx.rect(-0.6, -0.21, 1.2, 0.2);
  ctx.clip();
  disc(ctx, c.white, 0.02, 0.06, 0.2, 0.17);
  puffinHead(ctx, c, 0.02, -0.22, 0.1);
  ctx.restore();
};

const guillemot =
  (pose: 'stand' | 'call' | 'preen' | 'egg' | 'bow' | 'bridled'): Bird =>
  (ctx, c) => {
    feet(ctx, c.grey, -0.09);
    poly(ctx, c.black, [[-0.1, -0.16], [-0.24, -0.02], [-0.02, -0.06]]);
    shape(ctx, c.black, [[-0.05, -0.05], [-0.2, -0.27], [-0.18, -0.54], [-0.07, -0.72], [0.08, -0.72], [0.15, -0.5], [0.13, -0.2], [0.04, -0.05]]);
    shape(ctx, c.white, [[0.02, -0.055], [-0.055, -0.3], [0, -0.56], [0.1, -0.61], [0.16, -0.42], [0.135, -0.16], [0.07, -0.05]]);
    curve(ctx, lerpColor(c.black, c.white, 0.45), 0.018, [[-0.13, -0.3], [-0.1, -0.19], [-0.04, -0.14]]);
    if (pose === 'egg') {
      disc(ctx, c.egg, 0.14, -0.075, 0.1, 0.075, 0.25);
      for (const [x, y] of [[0.12, -0.1], [0.17, -0.07], [0.1, -0.05]]) disc(ctx, c.black, x, y, 0.012);
    }
    const [hx, hy, turn] = { stand: [0.05, -0.89, 0], call: [0.06, -0.91, -0.85], preen: [-0.1, -0.78, 2.5], egg: [0.12, -0.8, 0.75], bow: [0.12, -0.84, 0.45], bridled: [0.03, -0.9, -0.25] }[pose];
    curve(ctx, c.black, 0.15, [[0, -0.62], [mix(0.0, hx, 0.5) - 0.02, mix(-0.66, hy, 0.6)], [hx, hy]]);
    ctx.save();
    ctx.translate(hx, hy);
    ctx.rotate(turn);
    if (pose === 'preen') ctx.scale(1, -1);
    disc(ctx, c.black, 0.02, 0, 0.1, 0.082);
    if (pose === 'call') {
      poly(ctx, c.black, [[0.09, -0.045], [0.33, -0.09], [0.1, 0.01]]);
      poly(ctx, c.black, [[0.09, 0.0], [0.3, 0.06], [0.08, 0.05]]);
    } else poly(ctx, c.black, [[0.09, -0.04], [0.34, 0.02], [0.09, 0.05]]);
    disc(ctx, c.white, 0.05, -0.018, 0.018);
    if (pose === 'bridled') curve(ctx, c.white, 0.014, [[0.05, -0.018], [-0.02, -0.005], [-0.06, 0.03]]);
    ctx.restore();
  };

const leaning: Bird = (ctx, c, own) => {
  for (const side of [-1, 1]) {
    ctx.save();
    ctx.translate(side * 0.2, 0);
    ctx.scale(-side, 1);
    guillemot('bow')(ctx, c, own);
    ctx.restore();
  }
};

type GullPose = 'stand' | 'scream' | 'nest' | 'feed' | 'pull' | 'tumble';
const chick = (ctx: Ctx, c: Plumage, x: number, y: number, size: number, open: boolean) => {
  disc(ctx, c.down, x, y - size * 0.55, size * 0.6, size * 0.55);
  disc(ctx, c.down, x + size * 0.1, y - size * 1.25, size * 0.42, size * 0.4);
  if (open) {
    poly(ctx, c.orange, [[x + size * 0.36, y - size * 1.5], [x + size * 0.86, y - size * 1.85], [x + size * 0.5, y - size * 1.25]]);
    poly(ctx, c.orange, [[x + size * 0.44, y - size * 1.24], [x + size * 0.92, y - size * 1.4], [x + size * 0.4, y - size * 1.05]]);
  } else poly(ctx, c.black, [[x + size * 0.46, y - size * 1.4], [x + size * 0.86, y - size * 1.2], [x + size * 0.46, y - size * 1.08]]);
  disc(ctx, c.black, x + size * 0.26, y - size * 1.34, size * 0.08);
};
const gull =
  (pose: GullPose): Bird =>
  (ctx, c) => {
    const wing = (points: readonly Dot[], tip: readonly Dot[]) => {
      shape(ctx, c.grey, points);
      shape(ctx, c.black, tip);
    };
    if (pose === 'pull') wing([[0.02, -0.56], [-0.2, -0.9], [-0.5, -1.2], [-0.42, -0.84], [-0.16, -0.46]], [[-0.36, -1.02], [-0.56, -1.28], [-0.45, -0.92]]);
    if (pose === 'nest') {
      shape(ctx, lerpColor(c.green, c.black, 0.3), [[-0.5, -0.02], [-0.46, -0.24], [0, -0.3], [0.46, -0.24], [0.5, -0.02], [0, 0.03]]);
      for (const [x, y] of [[-0.44, -0.2], [-0.2, -0.08], [0.1, -0.16], [0.34, -0.06]]) line(ctx, c.yellow, 0.022, [[x, y], [x + 0.17, y - 0.05]]);
    } else if (pose !== 'tumble') feet(ctx, c.orange, -0.36);
    else for (const [x, end] of [[-0.02, -0.12], [0.1, 0.18]]) line(ctx, c.orange, 0.035, [[x, -0.36], [end, -0.12], [end + 0.09, -0.08]]);
    shape(ctx, c.white, [[-0.5, -0.42], [-0.24, -0.6], [0.1, -0.68], [0.28, -0.54], [0.2, -0.34], [-0.1, -0.29]]);
    if (pose === 'tumble') {
      wing([[0.02, -0.5], [-0.06, -0.9], [-0.34, -1.2], [-0.4, -0.86], [-0.22, -0.48]], [[-0.22, -1.08], [-0.4, -1.3], [-0.41, -0.96]]);
      wing([[0.0, -0.44], [0.3, -0.16], [0.7, -0.1], [0.42, -0.36], [0.16, -0.58]], [[0.54, -0.16], [0.82, -0.06], [0.58, -0.28]]);
    } else if (pose === 'pull') wing([[0.06, -0.54], [0.0, -0.94], [-0.14, -1.3], [-0.26, -0.92], [-0.18, -0.48]], [[-0.08, -1.12], [-0.17, -1.4], [-0.22, -1.04]]);
    else wing([[-0.6, -0.42], [-0.32, -0.58], [0.04, -0.6], [0.1, -0.46], [-0.2, -0.36]], [[-0.46, -0.47], [-0.76, -0.38], [-0.44, -0.4]]);
    const [hx, hy, turn, open] = { stand: [0.28, -0.88, 0.05, 0], scream: [0.36, -0.98, -0.6, 1], nest: [0.24, -0.86, 0.1, 0], feed: [0.5, -0.56, 0.9, 0], pull: [0.5, -0.7, 0.15, 0], tumble: [0.44, -0.82, -0.3, 1] }[pose] as [number, number, number, number];
    curve(ctx, c.white, 0.19, [[0.12, -0.55], [mix(0.18, hx, 0.45), mix(-0.6, hy, 0.5)], [hx, hy]]);
    ctx.save();
    ctx.translate(hx, hy);
    ctx.rotate(turn);
    disc(ctx, c.white, 0.01, 0, 0.125, 0.11);
    if (open) {
      poly(ctx, c.yellow, [[0.09, -0.07], [0.33, -0.12], [0.11, 0.0]]);
      poly(ctx, c.yellow, [[0.1, 0.01], [0.3, 0.09], [0.08, 0.07]]);
    } else {
      poly(ctx, c.yellow, [[0.1, -0.06], [0.31, 0.0], [0.28, 0.045], [0.1, 0.055]]);
      disc(ctx, c.orange, 0.24, 0.025, 0.02);
    }
    disc(ctx, c.black, 0.055, -0.025, 0.02);
    ctx.restore();
    if (pose === 'nest') chick(ctx, c, 0.32, -0.2, 0.15, false);
    if (pose === 'feed') for (const [x, size] of [[0.78, 0.17], [0.98, 0.14]]) {
      ctx.save();
      ctx.translate(x, 0);
      ctx.scale(-1, 1);
      chick(ctx, c, 0, 0, size, true);
      ctx.restore();
    }
    if (pose === 'tumble') for (const [x, y, a] of [[-0.62, -0.5, 0.5], [0.62, -0.98, 2], [0.12, -1.26, 1.2]]) disc(ctx, c.white, x, y, 0.07, 0.024, a);
  };

/** Two gulls that pull at one fish. */
const quarrel: Bird = (ctx, c, own) => {
  for (const side of [-1, 1]) {
    ctx.save();
    ctx.translate(side * 0.92, 0);
    ctx.scale(-side, 1);
    gull('pull')(ctx, c, own);
    ctx.restore();
  }
  shape(ctx, c.silver, [[-0.16, -0.69], [0, -0.77], [0.16, -0.7], [0.24, -0.79], [0.26, -0.58], [0.16, -0.66], [0, -0.61]]);
};

const shag =
  (pose: 'dry' | 'stand'): Bird =>
  (ctx, c) => {
    const coat = lerpColor(c.black, c.green, 0.28);
    const sheen = lerpColor(coat, c.silver, 0.3);
    feet(ctx, c.black, -0.1);
    poly(ctx, coat, [[-0.1, -0.2], [-0.24, 0.02], [0, -0.04]]);
    shape(ctx, coat, [[-0.06, -0.06], [-0.18, -0.26], [-0.12, -0.52], [0.04, -0.6], [0.15, -0.46], [0.13, -0.18], [0.05, -0.06]]);
    if (pose === 'dry') {
      for (const s of [-1, 1]) {
        ctx.fillStyle = s < 0 ? coat : lerpColor(coat, c.black, 0.3);
        ctx.beginPath();
        ctx.moveTo(s * 0.04, -0.58);
        ctx.quadraticCurveTo(s * 0.3, -0.74, s * 0.52, -0.6);
        for (const [x, y] of [[0.56, -0.2], [0.46, -0.32], [0.42, -0.12], [0.33, -0.26], [0.27, -0.1], [0.2, -0.24]]) ctx.lineTo(s * x, y);
        ctx.closePath();
        ctx.fill();
        for (const x of [0.2, 0.32, 0.44]) line(ctx, sheen, 0.014, [[s * x, -0.62], [s * (x + 0.02), -0.36]]);
      }
    } else curve(ctx, sheen, 0.02, [[-0.1, -0.46], [-0.1, -0.28], [0, -0.12]]);
    curve(ctx, coat, 0.095, [[0.03, -0.52], [0.13, -0.68], [0.02, -0.82], [0.09, -0.94]]);
    disc(ctx, coat, 0.11, -0.95, 0.075, 0.055);
    curve(ctx, coat, 0.025, [[0.09, -0.99], [0.06, -1.06], [0.0, -1.06]]);
    line(ctx, c.yellow, 0.034, [[0.16, -0.95], [0.32, -0.945], [0.335, -0.915]]);
    disc(ctx, c.yellow, 0.125, -0.96, 0.016);
  };

/** Birds in the air, wings about 1 wide on each side, flying to the right. */
const glideGull: Bird = (ctx, c) => {
  shape(ctx, lerpColor(c.grey, c.black, 0.2), [[0.12, -0.02], [0.2, -0.4], [0.02, -0.78], [-0.16, -0.95], [-0.14, -0.5], [-0.12, -0.06]]);
  shape(ctx, c.black, [[0.0, -0.76], [-0.22, -1.03], [-0.15, -0.7]]);
  poly(ctx, c.white, [[-0.3, -0.02], [-0.62, -0.1], [-0.6, 0.08], [-0.28, 0.06]]);
  shape(ctx, c.white, [[-0.42, 0.0], [-0.1, -0.13], [0.26, -0.12], [0.44, -0.05], [0.26, 0.09], [-0.1, 0.12]]);
  disc(ctx, c.white, 0.42, -0.05, 0.105, 0.09);
  poly(ctx, c.yellow, [[0.5, -0.09], [0.68, -0.03], [0.5, 0.0]]);
  disc(ctx, c.black, 0.45, -0.075, 0.018);
  shape(ctx, c.grey, [[0.16, 0.0], [0.14, 0.34], [-0.1, 0.62], [-0.44, 0.84], [-0.34, 0.42], [-0.18, 0.02]]);
  shape(ctx, c.black, [[-0.16, 0.65], [-0.52, 0.9], [-0.38, 0.6]]);
};
const flyPuffin: Bird = (ctx, c) => {
  shape(ctx, lerpColor(c.black, c.grey, 0.25), [[0.1, -0.05], [0.14, -0.36], [-0.06, -0.66], [-0.2, -0.36], [-0.12, -0.04]]);
  for (const y of [0.02, 0.1]) line(ctx, c.orange, 0.06, [[-0.34, y], [-0.56, y + 0.03]]);
  shape(ctx, c.black, [[-0.42, 0.0], [-0.14, -0.15], [0.2, -0.13], [0.34, 0.0], [0.1, 0.1], [-0.2, 0.09]]);
  shape(ctx, c.white, [[-0.36, 0.05], [-0.06, 0.04], [0.26, 0.02], [0.18, 0.14], [-0.1, 0.17]]);
  puffinHead(ctx, c, 0.38, -0.06, 0.05, true);
  shape(ctx, c.black, [[0.14, 0.0], [0.04, 0.32], [-0.24, 0.54], [-0.26, 0.24], [-0.14, 0.0]]);
};
const glideGannet: Bird = (ctx, c) => {
  shape(ctx, lerpColor(c.white, c.grey, 0.5), [[0.14, -0.04], [0.16, -0.42], [-0.06, -0.86], [-0.3, -1.08], [-0.2, -0.56], [-0.1, -0.06]]);
  shape(ctx, c.black, [[-0.04, -0.82], [-0.36, -1.16], [-0.22, -0.72]]);
  poly(ctx, c.white, [[-0.34, -0.04], [-0.74, -0.02], [-0.32, 0.07]]);
  shape(ctx, c.white, [[-0.5, 0.0], [-0.1, -0.12], [0.3, -0.1], [0.56, -0.05], [0.3, 0.07], [-0.1, 0.12]]);
  disc(ctx, c.buff, 0.54, -0.05, 0.13, 0.08, 0.05);
  poly(ctx, c.silver, [[0.64, -0.09], [0.9, -0.02], [0.63, 0.0]]);
  disc(ctx, c.black, 0.59, -0.065, 0.018);
  shape(ctx, c.white, [[0.2, 0.0], [0.16, 0.36], [-0.06, 0.72], [-0.42, 0.98], [-0.32, 0.5], [-0.16, 0.04]]);
  shape(ctx, c.black, [[-0.12, 0.74], [-0.52, 1.06], [-0.36, 0.68]]);
};
/** Gannet that drops into the sea, beak down. */
const diveGannet: Bird = (ctx, c) => {
  for (const [x, y] of [[-0.16, -1.1], [0.0, -1.3], [0.16, -1.06]]) line(ctx, c.white, 0.022, [[x, y], [x, y - 0.34]]);
  shape(ctx, c.white, [[-0.05, -0.72], [-0.16, -0.36], [-0.09, 0.0], [0.0, 0.2], [0.09, 0.0], [0.16, -0.36], [0.05, -0.72]]);
  for (const s of [-1, 1]) {
    shape(ctx, lerpColor(c.white, c.grey, 0.35), [[s * 0.06, 0.02], [s * 0.26, -0.2], [s * 0.24, -0.62], [s * 0.14, -0.96], [s * 0.1, -0.5]]);
    shape(ctx, c.black, [[s * 0.23, -0.6], [s * 0.2, -0.86], [s * 0.12, -1.06], [s * 0.15, -0.7]]);
  }
  disc(ctx, c.buff, 0, 0.2, 0.085, 0.13);
  poly(ctx, c.silver, [[-0.045, 0.3], [0, 0.56], [0.045, 0.3]]);
  for (const s of [-1, 1]) disc(ctx, c.black, s * 0.045, 0.24, 0.016);
};

/** Seal, about 1 long, on y = 0. */
function seal(ctx: Ctx, coat: string, belly: string, dark: string, pose: number) {
  if (pose > 0.6) {
    // Only the head, out of the water
    disc(ctx, coat, 0, -0.08, 0.17, 0.2);
    disc(ctx, belly, 0.03, -0.03, 0.1, 0.075);
    for (const x of [-0.05, 0.1]) disc(ctx, dark, x, -0.14, 0.024);
    disc(ctx, dark, 0.03, -0.065, 0.026, 0.018);
    return;
  }
  poly(ctx, coat, [[-0.42, -0.12], [-0.64, -0.32], [-0.58, -0.14], [-0.68, -0.05]]);
  shape(ctx, coat, [[-0.5, -0.1], [-0.2, -0.26], [0.14, -0.3], [0.3, -0.48], [0.46, -0.52], [0.52, -0.36], [0.4, -0.1], [0.1, 0.01], [-0.3, 0.0]]);
  shape(ctx, belly, [[-0.2, -0.02], [0.1, -0.12], [0.34, -0.2], [0.36, -0.08], [0.1, 0.0]]);
  shape(ctx, lerpColor(coat, dark, 0.25), [[0.16, -0.18], [0.28, -0.1], [0.24, 0.02], [0.1, 0.0]]);
  disc(ctx, belly, 0.51, -0.4, 0.06, 0.045);
  disc(ctx, dark, 0.555, -0.42, 0.02);
  disc(ctx, dark, 0.45, -0.46, 0.02);
  for (const [x, y] of [[-0.24, -0.16], [-0.06, -0.21], [0.08, -0.2]]) disc(ctx, lerpColor(coat, dark, 0.3), x, y, 0.026, 0.018);
}

// scheme-mode: tonal
export const seabirdCliffColonies: PatternGenerator = {
  name: 'seabird-cliff-colonies',
  displayName: 'Seabird Cliff Colonies',
  description:
    'Layered sea cliffs full of birds: puffins with fish, guillemots and their eggs, quarrelling gulls, nests, chicks, drying shags and one failed landing. Gannets cross the air, seals rest in the surf and spray.',
  paramDefs,

  generate(ctx, options) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const { width, height } = options;
    const birdSize = getParam(options, paramDefs, 'birdSize');
    const crowding = getParam(options, paramDefs, 'crowding');
    const surf = getParam(options, paramDefs, 'surf');
    const granularity = getParam(options, paramDefs, 'granularity');
    const whole = forkRand(rand);
    const blockAt = forkPlaces(rand);
    const ledgeAt = forkPlaces(rand);
    const seaAt = forkPlaces(rand);
    const airAt = forkPlaces(rand);

    const tones = toneSet(bg, fgColors);
    const { pool, rich, night, ink, pale, hue } = tones;
    const unit = Math.min(width, height) / granularity;
    const [slide, turn] = rolls(whole, 2);
    const thin = (w: number) => Math.max(w, 0.8 / unit);

    const sea = rich ? relight(hue(205), night ? 30 : 42) : night ? lerpColor(bg, pool[0], 0.14) : lerpColor(bg, pool[0], 0.72);
    const seaLit = lerpColor(sea, rich ? relight(hue(185), 72) : pale, night ? 0.35 : 0.45);
    const seaDeep = lerpColor(sea, ink, night ? 0.45 : 0.35);
    const foam = lerpColor(pale, seaLit, 0.12);
    const stones = rich
      ? [relight(hue(28), night ? 44 : 62), relight(hue(18), night ? 38 : 56), relight(hue(42), night ? 48 : 68), lerpColor(relight(hue(25), night ? 34 : 50), hue(270), 0.18)].map((color) => lerpColor(color, bg, night ? 0.32 : 0.26))
      : (night ? [0.34, 0.26, 0.42, 0.3] : [0.34, 0.42, 0.27, 0.48]).map((share) => lerpColor(bg, pool[0], share));
    const cleft = lerpColor(stones[3], ink, night ? 0.72 : 0.6);
    const grass = rich ? lerpColor(relight(hue(110), night ? 40 : 46), hue(70), 0.25) : lerpColor(bg, pool[0], night ? 0.6 : 0.62);
    const thrift = rich ? lerpColor(hue(340), pale, 0.25) : pale;
    const black = rich ? lerpColor(ink, hue(230), 0.08) : ink;
    const plumage: Plumage = {
      white: pale,
      black: night && glow(ink) < 1.25 ? lerpColor(ink, pale, 0.06) : black,
      grey: lerpColor(ink, pale, 0.62),
      buff: rich ? lerpColor(hue(45), pale, 0.45) : lerpColor(pale, pool[0], 0.2),
      orange: rich ? hue(22) : lerpColor(pool[0], pale, night ? 0.1 : 0.3),
      yellow: rich ? hue(48) : lerpColor(pool[0], pale, 0.5),
      silver: rich ? lerpColor(relight(hue(205), 70), pale, 0.3) : lerpColor(pale, pool[0], 0.25),
      down: lerpColor(rich ? lerpColor(hue(40), ink, 0.25) : pool[0], pale, 0.45),
      egg: rich ? relight(hue(180), 78) : lerpColor(pale, pool[0], 0.12),
      green: grass,
    };

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const [halfW, halfH] = [width / 2 / unit, height / 2 / unit];
    const [col0, col1] = [Math.floor((-halfW - 0.5) / BLOCK) - 1, Math.ceil((halfW + 0.5) / BLOCK)];

    interface Ledge {
      x0: number;
      x1: number;
      /** Height in the middle of the block, before it is tilted. */
      y: number;
      floor: number;
      thick: number;
      tone: number;
    }
    interface Block {
      col: number;
      middle: number;
      tilt: number;
      ledges: Ledge[];
    }
    const edgeAt = (col: number, storey: number) => (col + (slide - 0.5) + (blockAt(col, storey * 2 + 1)() - 0.5) * 0.56 + (storey & 1 ? 0.5 : 0)) * BLOCK;
    const blockOf = (col: number, storey: number): Block => {
      const own = blockAt(col, storey * 2);
      const [x0, x1] = [edgeAt(col, storey), edgeAt(col + 1, storey)];
      const [high, lean, shift] = rolls(own, 3);
      const ledges: Ledge[] = [];
      let y = -0.405 + (high - 0.5) * 0.11;
      for (let i = 0; y < SEA + 0.05; i++) {
        const [thick, l, r, floor, tone] = rolls(own, 5);
        const deep = 0.1 + thick * 0.075;
        ledges.push({ x0: x0 + (l - 0.5) * 0.045, x1: x1 + (r - 0.5) * 0.045, y, floor: 0.012 + floor * 0.016, thick: deep, tone: (i + Math.floor(shift * 4) + Math.floor(tone * 1.4)) % 4 });
        y += deep;
      }
      return { col, middle: (x0 + x1) / 2, tilt: (lean - 0.5) * 0.2, ledges };
    };

    const storeys = Array.from({ length: Math.ceil(halfH + 0.6) - Math.floor(-halfH - 0.4) + 1 }, (_, i) => Math.floor(-halfH - 0.4) + i);
    for (const storey of storeys) {
      ctx.save();
      ctx.translate(0, storey);
      const blocks = Array.from({ length: col1 - col0 + 1 }, (_, i) => blockOf(col0 + i, storey));

      // The dark behind the clefts
      for (const { tilt, middle, ledges } of blocks) {
        const [{ x0, x1, y }] = ledges;
        poly(ctx, cleft, [[x0 - 0.025, y + 0.03 + (x0 - middle) * tilt], [x1 + 0.025, y + 0.03 + (x1 - middle) * tilt], [x1 + 0.025, SEA + 0.1], [x0 - 0.025, SEA + 0.1]]);
      }
      // The rock, block by block from the top ledge down
      for (const { col, middle, tilt, ledges } of blocks) {
        const at = (x: number, y: number): Dot => [x, y + (x - middle) * tilt];
        for (const [i, { x0, x1, y, floor, thick, tone }] of ledges.entries()) {
          const own = ledgeAt(col, storey * 50 + i);
          const face = stones[tone];
          const wide = x1 - x0;
          const bumps = Array.from({ length: 6 }, (_, k) => own() * 0.007 + (k % 2) * 0.004);
          const topLine = bumps.map((bump, k) => at(x0 + (k / 5) * wide, y - bump));
          poly(ctx, lerpColor(face, pale, night ? 0.24 : 0.45), [...topLine, at(x1, y + thick + 0.05), at(x0, y + thick + 0.05)]);
          const front = bumps.map((bump, k) => at(x0 + (k / 5) * wide, y + floor + bump * 0.8));
          poly(ctx, face, [...front, at(x1 - 0.004, y + thick + 0.06), at(x0 + 0.004, y + thick + 0.06)]);
          // Dark side, thin layers and cracks
          poly(ctx, lerpColor(face, ink, night ? 0.35 : 0.2), [at(x1 - 0.04 - bumps[1] * 2, y + floor + 0.004), at(x1, y + floor + 0.002), at(x1, y + thick + 0.06), at(x1 - 0.028 - bumps[3] * 2, y + thick + 0.06)]);
          const seam = lerpColor(face, ink, night ? 0.4 : 0.26);
          for (const part of [0.45, 0.72]) {
            const [a, b, c] = rolls(own, 3);
            const [from, to] = [x0 + wide * a * 0.35, x1 - wide * b * 0.35];
            curve(ctx, seam, thin(0.0035), [at(from, y + thick * part), at((from + to) / 2, y + thick * part + (c - 0.5) * 0.012), at(to, y + thick * part)]);
          }
          const [c1, c2, spot, patch] = rolls(own, 4);
          const cx = x0 + wide * (0.15 + c1 * 0.7);
          line(ctx, seam, thin(0.004), [at(cx, y + floor), at(cx + (c2 - 0.5) * 0.03, y + thick * 0.5), at(cx + (c1 - 0.5) * 0.04, y + thick)]);
          if (spot < 0.35) {
            // Lichen
            ctx.fillStyle = withAlpha(rich ? hue(48) : pale, 0.6);
            ctx.beginPath();
            for (let k = 0; k < 9; k++) {
              const [dx, dy, r] = rolls(own, 3);
              const [lx, ly] = at(x0 + wide * (0.2 + patch * 0.55) + (dx - 0.5) * 0.07, y + thick * 0.55 + (dy - 0.5) * 0.035);
              ctx.moveTo(lx + 0.002 + r * 0.005, ly);
              ctx.ellipse(lx, ly, 0.002 + r * 0.005, 0.0015 + r * 0.0035, 0, 0, TAU);
            }
            ctx.fill();
          }
        }
        // Grass and pink flowers on the top
        const [{ x0, x1, y }] = ledges;
        const own = blockAt(col, storey * 2 + 7000);
        const wide = x1 - x0;
        const lower: Dot[] = Array.from({ length: 9 }, (_, k) => at(x1 + 0.008 - (k / 8) * (wide + 0.016), y + 0.012 + (k % 2) * 0.014 + own() * 0.014));
        poly(ctx, lerpColor(grass, ink, 0.3), lower.map(([x, py]) => [x, py + 0.008] as const).concat([at(x0, y), at(x1, y)]));
        shape(ctx, grass, [at(x0 - 0.006, y - 0.012), at(mix(x0, x1, 0.3), y - 0.026), at(mix(x0, x1, 0.7), y - 0.022), at(x1 + 0.006, y - 0.01), ...lower]);
        for (let k = 0; k < 9; k++) {
          const [a, b, c] = rolls(own, 3);
          const [x, py] = at(x0 + a * wide, y - 0.016 + b * 0.02);
          if (c < 0.5) for (const dx of [-0.006, 0, 0.006]) line(ctx, lerpColor(grass, pale, 0.2), thin(0.0028), [[x, py], [x + dx, py - 0.02 - b * 0.01]]);
          else {
            line(ctx, lerpColor(grass, ink, 0.2), thin(0.0025), [[x, py], [x, py - 0.018]]);
            disc(ctx, thrift, x, py - 0.022, 0.008, 0.0065);
          }
        }
      }
      // Clefts between the blocks
      for (const { col, tilt, middle, ledges } of blocks) {
        const own = blockAt(col, storey * 2 + 9000);
        const side = ledges.slice(1).flatMap(({ x1, y, thick }) => [y, y + thick * 0.55].map((py): Dot => [x1 + (own() - 0.5) * 0.012, py + (x1 - middle) * tilt]));
        poly(ctx, cleft, [...side.map(([x, y]) => [x - 0.002 - own() * 0.007, y] as const), ...side.reverse().map(([x, y]) => [x + 0.002 + own() * 0.007, y] as const)]);
      }

      // The birds, from the top ledge down
      const put = (bird: Bird, x: number, y: number, size: number, mirror: number, own: Rand, angle = 0) => {
        ctx.save();
        ctx.translate(x, y);
        ctx.rotate(angle);
        ctx.scale(size * mirror, size);
        bird(ctx, plumage, own);
        ctx.restore();
      };
      for (const { col, middle, tilt, ledges } of blocks) {
        for (const [i, { x0, x1, y, floor }] of ledges.entries()) {
          if (y > SEA - 0.02) continue;
          const own = ledgeAt(col, storey * 50 + 25 + i);
          const wide = x1 - x0 - 0.05;
          const stand = (x: number): number => y + floor * 0.75 + (x - middle) * tilt;
          const s = own() < 0.5 ? -1 : 1;
          const theme = i === 0 ? 'puffins' : (['guillemots', 'nest', 'guillemots', 'quarrel', 'eggs', 'feed', 'puffins', 'shags', 'guillemots', 'landing'] as const)[(((col * 7 + i * 3 + storey * 5 + Math.floor(turn * 50)) % 10) + 10) % 10];
          const flock = (birds: readonly Bird[], size: number, gap: number, from = 0, to = 1, chance = crowding) => {
            const start = x0 + 0.025 + wide * from;
            const room = wide * (to - from);
            const count = Math.floor(room / (gap * size));
            for (let k = 0; k < count; k++) {
              const [come, off, kind, way, scale] = rolls(own, 5);
              if (come > chance) continue;
              const x = start + ((k + 0.5 + (off - 0.5) * 0.35) / count) * room;
              put(pick(birds, kind), x, stand(x), size * (0.92 + scale * 0.16), way < 0.5 ? -1 : 1, own);
            }
          };
          const b = birdSize;
          const centre = x0 + 0.025 + wide * (0.42 + own() * 0.16);
          if (theme === 'puffins') {
            const pair = own();
            const at = s < 0 ? 0.75 : 0.25;
            const px = x0 + 0.025 + wide * at;
            if (i === 0 && pair < 0.5) put(burrow, px, stand(px) + 0.012, 0.115 * b, s, own);
            else if (pair < crowding) put(kissing, px, stand(px), 0.105 * b, 1, own);
            flock([puffin('stand'), puffin('fish'), puffin('flap'), puffin('nap'), puffin('stand')], 0.105 * b, 0.78, s < 0 ? 0 : 0.52, s < 0 ? 0.48 : 1);
          } else if (theme === 'guillemots') {
            flock([guillemot('stand'), guillemot('call'), guillemot('preen'), guillemot('bridled'), guillemot('stand'), leaning], 0.112 * b, 0.5, 0, 1, crowding * 1.05);
          } else if (theme === 'eggs') {
            flock([guillemot('egg'), guillemot('egg'), guillemot('stand')], 0.112 * b, 0.68);
          } else if (theme === 'nest') {
            put(gull('nest'), centre, stand(centre), 0.125 * b, s, own);
            if (wide > 0.28 * b && own() < crowding) put(gull(turn < 0.5 === s < 0 ? 'scream' : 'stand'), centre - s * 0.14 * b, stand(centre - s * 0.14 * b), 0.115 * b, s, own);
          } else if (theme === 'quarrel') {
            put(quarrel, centre, stand(centre), Math.min(0.12 * b, wide / 2.5), 1, own);
          } else if (theme === 'feed') {
            put(gull('feed'), centre - s * 0.04 * b, stand(centre), 0.12 * b, s, own);
          } else if (theme === 'landing') {
            put(gull('tumble'), centre, stand(centre) - 0.012, 0.135 * b, s, own, s * (0.55 + own() * 0.4));
            flock([guillemot('call'), guillemot('stand')], 0.108 * b, 0.55, s < 0 ? 0.72 : 0, s < 0 ? 1 : 0.28);
          } else {
            put(shag('dry'), centre, stand(centre), 0.155 * b, s, own);
            if (own() < crowding) put(shag('stand'), centre + s * 0.13 * b, stand(centre + s * 0.13 * b), 0.14 * b, -s, own);
          }
        }
      }

      // The sea in front: swell, rocks with seals, and spray against the rock
      const swell = (y: number, tall: number, long: number, phase: number, color: string) => {
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.moveTo(-halfW - 0.05, 0.8);
        const n0 = Math.floor((-halfW - 0.1) / long) - 1;
        for (let n = n0; n <= Math.ceil((halfW + 0.1) / long) + 1; n++) {
          const x = (n + phase) * long;
          if (n === n0) ctx.lineTo(x, y);
          // Each wave leans over to the right
          ctx.bezierCurveTo(x + long * 0.35, y, x + long * 0.5, y - tall, x + long * 0.8, y - tall);
          ctx.bezierCurveTo(x + long * 0.94, y - tall, x + long * 0.86, y, x + long, y);
        }
        ctx.lineTo(halfW + 0.05, 0.8);
        ctx.closePath();
        ctx.fill();
      };
      const wild = 0.012 + surf * 0.034;
      const SPLASH = 0.2;
      const splash = (col: number, y: number, power: number, lane: number) => {
        const own = seaAt(col, storey * 30 + lane);
        const [a, high, big] = rolls(own, 3);
        const x = (col + a) * SPLASH;
        const h = (0.035 + high * 0.12) * (0.25 + surf) * power;
        for (const [tone, grow] of [[seaLit, 1.12], [foam, 0.9]] as const) {
          const plume: Dot[] = Array.from({ length: 11 }, (_, k) => {
            const t = k / 10;
            const reach = h * grow * Math.sin(Math.PI * t) ** 0.7 * (k % 2 ? 1.25 : 0.72);
            return [x + (t - 0.5) * (0.12 + big * 0.1) * (0.7 + surf * 0.5) * (1 + Math.sin(Math.PI * t) * 0.35), y - reach] as const;
          });
          shape(ctx, tone, [...plume, [x, y + 0.03]]);
        }
        ctx.fillStyle = foam;
        ctx.beginPath();
        for (let k = 0; k < 9; k++) {
          const [c, d, e] = rolls(own, 3);
          const r = 0.002 + e * 0.0055;
          const [dx, dy] = [(c - 0.5) * 0.24, -h * (0.7 + d * 0.95)];
          ctx.moveTo(x + dx + r, y + dy);
          ctx.arc(x + dx, y + dy, r, 0, TAU);
        }
        ctx.fill();
      };
      const lanes = [Math.floor((-halfW - 0.3) / SPLASH), Math.ceil((halfW + 0.3) / SPLASH)];
      for (let col = lanes[0]; col <= lanes[1]; col++) splash(col, SEA + 0.03, 1, 1);
      swell(SEA + 0.03, wild * 0.7, 0.19, 0.2, foam);
      swell(SEA + 0.042, wild * 0.7, 0.19, 0.22, seaLit);
      const REEF = 0.62;
      for (let col = Math.floor((-halfW - 0.4) / REEF); col <= Math.ceil((halfW + 0.4) / REEF); col++) {
        const own = seaAt(col, storey * 30 + 11);
        const [a, come, wide, mirror, pose, tone] = rolls(own, 6);
        const x = (col + 0.2 + a * 0.6 + (storey & 1 ? 0.5 : 0)) * REEF;
        const s = mirror < 0.5 ? -1 : 1;
        const coat = lerpColor(lerpColor(ink, pale, 0.38 + tone * 0.2), rich ? hue(28) : pool[0], 0.18);
        const belly = lerpColor(coat, pale, 0.5);
        const y = SEA + 0.075;
        if (come < 0.72) {
          const w = 0.12 + wide * 0.05;
          const rock = lerpColor(stones[3], ink, 0.4);
          shape(ctx, rock, [[x - w, y + 0.03], [x - w * 0.8, y - 0.012], [x - w * 0.2, y - 0.024], [x + w * 0.6, y - 0.02], [x + w * 1.05, y + 0.03]]);
          line(ctx, lerpColor(rock, pale, 0.35), 0.006, [[x - w * 0.7, y - 0.012], [x - w * 0.1, y - 0.021], [x + w * 0.5, y - 0.018]]);
          put((c) => seal(c, coat, belly, ink, pose * 0.6), x, y - 0.012, 0.2 * (0.85 + birdSize * 0.15), s, own);
        } else put((c) => seal(c, coat, belly, ink, 1), x, y + 0.01, 0.2, s, own);
      }
      swell(SEA + 0.078, wild, 0.27, 0.55, foam);
      swell(SEA + 0.094, wild, 0.27, 0.57, sea);
      for (let col = lanes[0]; col <= lanes[1]; col++) if (seaAt(col, storey * 30 + 3)() < 0.2 + surf * 0.35) splash(col, SEA + 0.11, 0.55, 4);
      swell(SEA + 0.13, wild * 1.15, 0.36, 0.1, foam);
      swell(SEA + 0.148, wild * 1.15, 0.36, 0.115, seaDeep);
      ctx.strokeStyle = withAlpha(seaLit, 0.7);
      ctx.lineWidth = thin(0.004);
      ctx.lineCap = 'round';
      ctx.beginPath();
      for (let col = Math.floor((-halfW - 0.1) / 0.14); col <= Math.ceil((halfW + 0.1) / 0.14); col++) {
        const [a, b, c] = rolls(seaAt(col, storey * 30 + 12), 3);
        const [x, y] = [(col + a) * 0.14, SEA + 0.165 + b * 0.05];
        ctx.moveTo(x, y);
        ctx.quadraticCurveTo(x + 0.02 + c * 0.02, y - 0.006, x + 0.04 + c * 0.04, y);
      }
      ctx.stroke();
      ctx.restore();
    }

    // Birds in the air, all over the picture, with a shadow on the rock
    const SKY_X = 0.7;
    const SKY_Y = 0.5;
    const shade = lerpColor(stones[1], ink, night ? 0.5 : 0.34);
    const shadow = Object.fromEntries(Object.keys(plumage).map((key) => [key, shade])) as unknown as Plumage;
    for (let row = Math.floor((-halfH - 0.3) / SKY_Y); row <= Math.ceil((halfH + 0.3) / SKY_Y); row++) {
      for (let col = Math.floor((-halfW - 0.4) / SKY_X) - 1; col <= Math.ceil((halfW + 0.4) / SKY_X); col++) {
        const own = airAt(col, row);
        const [come, a, b, big, way, climb] = rolls(own, 6);
        if (come > 0.35 + crowding * 0.4) continue;
        const [x, y] = [(col + 0.15 + a * 0.7 + (row & 1 ? 0.5 : 0)) * SKY_X, (row + 0.2 + b * 0.6) * SKY_Y];
        const kind = (((col * 3 + row * 5 + Math.floor(turn * 40)) % 7) + 7) % 7;
        const bird = [glideGull, glideGannet, flyPuffin, glideGull, diveGannet, flyPuffin, glideGannet][kind];
        const size = [0.14, 0.2, 0.135, 0.115, 0.15, 0.12, 0.165][kind] * (0.85 + big * 0.3) * (0.5 + birdSize * 0.5);
        const s = way < 0.72 ? 1 : -1;
        const angle = bird === diveGannet ? (climb - 0.5) * 0.3 : (climb - 0.62) * 0.6 * s;
        for (const [colors, dx, dy] of [[shadow, 0.03, 0.045], [plumage, 0, 0]] as const) {
          ctx.save();
          ctx.translate(x + dx, y + dy);
          ctx.rotate(angle);
          ctx.scale(size * s, size);
          bird(ctx, colors, own);
          ctx.restore();
        }
      }
    }
    ctx.restore();
  },
};

/** The same hue at another lightness. */
function relight(color: string, lightness: number): string {
  const { h, s } = rgbToHsl(...hexToRgb(color));
  return rgbToHex(...hslToRgb(h, Math.min(s, 50), lightness));
}
