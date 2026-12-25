import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getParam, getStaticParamKeys, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Point, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'cropSize', label: 'Crop Size', min: 0.75, max: 1.6, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'dotSize', label: 'Dot Size', min: 0.6, max: 1.8, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'inkShift', label: 'Ink Shift', min: 0, max: 1, step: 0.05, defaultValue: 0.45 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
/** Size of a panel, as a share of the canvas's short side. */
const PANEL_W = 0.78;
const PANEL_H = 0.64;
const GUTTER = 0.022;
type Ctx = CanvasRenderingContext2D;
type Pair = readonly [number, number];

const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const clamp01 = (value: number) => Math.max(0, Math.min(1, value));

/** Points on a smooth curve through `knots`. */
function smooth(knots: readonly Pair[], closed = false): Point[] {
  const count = knots.length;
  const at = (i: number) => (closed ? knots[((i % count) + count) % count] : knots[Math.max(0, Math.min(count - 1, i))]);
  const points: Point[] = [];
  for (let k = 0; k < (closed ? count : count - 1); k++) {
    const [a, b, c, d] = [at(k - 1), at(k), at(k + 1), at(k + 2)];
    for (let s = 0; s < 8; s++) {
      const t = s / 8;
      const spline = (axis: 0 | 1) =>
        0.5 * (2 * b[axis] + (c[axis] - a[axis]) * t + (2 * a[axis] - 5 * b[axis] + 4 * c[axis] - d[axis]) * t * t + (3 * b[axis] - a[axis] - 3 * c[axis] + d[axis]) * t * t * t);
      points.push({ x: spline(0), y: spline(1) });
    }
  }
  if (!closed) points.push({ x: knots[count - 1][0], y: knots[count - 1][1] });
  return points;
}

function tracePoints(ctx: Ctx, points: readonly Point[]) {
  points.forEach(({ x, y }, i) => (i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
}

/** A brush line that swells in the middle. `heads` are the widths at both ends, as shares of `width`. */
function traceInk(ctx: Ctx, knots: readonly Pair[], width: number, heads: Pair = [0.1, 0.1], swell = 0.5) {
  const points = smooth(knots);
  const last = points.length - 1;
  const sides = points.map(({ x, y }, i) => {
    const [from, to] = [points[Math.max(0, i - 1)], points[Math.min(last, i + 1)]];
    const length = Math.hypot(to.x - from.x, to.y - from.y) || 1;
    const t = i / last;
    const press = t < swell ? mix(heads[0], 1, Math.sin(((t / swell) * Math.PI) / 2)) : mix(heads[1], 1, Math.sin((((1 - t) / (1 - swell)) * Math.PI) / 2));
    const half = (width / 2) * press;
    return { left: { x: x - ((to.y - from.y) / length) * half, y: y + ((to.x - from.x) / length) * half }, right: { x: x + ((to.y - from.y) / length) * half, y: y - ((to.x - from.x) / length) * half } };
  });
  tracePoints(ctx, sides.map(({ left }) => left));
  for (let i = last; i >= 0; i--) ctx.lineTo(sides[i].right.x, sides[i].right.y);
  ctx.closePath();
}

interface Inks {
  ink: string;
  paper: string;
  /** Skin is this colour in dots over the paper */
  skin: string;
  lips: string;
  hair: string;
  flash: string;
  iris: string;
  ground: string;
  extra: string;
}

/** What a close-up can use. Its picture has its middle at (0, 0) and fills at least -1 to 1 both ways. */
interface Sheet {
  ctx: Ctx;
  inks: Inks;
  random: Rand;
  /** Half the panel in the picture's own measure */
  halfW: number;
  halfH: number;
  /** Fill the current path with a flat colour on the colour plate */
  flat(color: string, trace: () => void): void;
  /** Fill a path with dots; `tone` gives the covered share from 0 to 1 */
  dots(color: string, tone: (x: number, y: number) => number, trace?: () => void): void;
  /** Black plate */
  line(knots: readonly Pair[], width: number, heads?: Pair, swell?: number): void;
  solid(trace: () => void, color?: string): void;
}

const loop = (ctx: Ctx, knots: readonly Pair[]) => () => {
  tracePoints(ctx, smooth(knots, true));
  ctx.closePath();
};
const ring = (ctx: Ctx, x: number, y: number, rx: number, ry = rx, turn = 0) => () => {
  ctx.moveTo(x + Math.cos(turn) * rx, y + Math.sin(turn) * rx);
  ctx.ellipse(x, y, rx, ry, turn, 0, TAU);
};

function drawBrow(sheet: Sheet, lift: number) {
  const { ctx } = sheet;
  const brow = () => {
    ctx.moveTo(-0.98, -0.62 - lift);
    ctx.bezierCurveTo(-0.6, -0.98 - lift, 0.2, -1.14 - lift, 1.12, -0.66 - lift * 0.5);
    ctx.bezierCurveTo(0.4, -0.95 - lift, -0.3, -0.86 - lift, -0.9, -0.5 - lift);
    ctx.closePath();
  };
  sheet.solid(brow);
  sheet.line([[-0.6, -0.76 - lift], [-0.1, -0.93 - lift], [0.4, -0.93 - lift]], 0.022, [0.1, 0.1]);
}

function drawTear(sheet: Sheet, x: number, y: number, size: number) {
  const { ctx, inks } = sheet;
  const drop = (s: number) => () => {
    ctx.moveTo(x, y - 0.62 * s * size);
    ctx.bezierCurveTo(x + 0.06 * s * size, y - 0.3 * s * size, x + 0.3 * s * size, y - 0.05 * s * size, x + 0.3 * s * size, y + 0.16 * s * size);
    ctx.bezierCurveTo(x + 0.3 * s * size, y + 0.55 * s * size, x - 0.3 * s * size, y + 0.55 * s * size, x - 0.3 * s * size, y + 0.16 * s * size);
    ctx.bezierCurveTo(x - 0.3 * s * size, y - 0.05 * s * size, x - 0.06 * s * size, y - 0.3 * s * size, x, y - 0.62 * s * size);
    ctx.closePath();
  };
  sheet.solid(drop(1.2));
  sheet.solid(drop(1), inks.paper);
  sheet.dots(inks.iris, (dx, dy) => clamp01(0.12 + ((dx - x) / size + 0.2) * 0.7 + ((dy - y) / size) * 0.55), drop(1));
  sheet.solid(() => {
    ctx.moveTo(x - 0.2 * size, y + 0.1 * size);
    ctx.quadraticCurveTo(x - 0.2 * size, y - 0.06 * size, x - 0.09 * size, y - 0.18 * size);
    ctx.quadraticCurveTo(x - 0.12 * size, y + 0.05 * size, x - 0.11 * size, y + 0.2 * size);
    ctx.closePath();
  }, inks.paper);
}

const skinGround = (sheet: Sheet, tone: (x: number, y: number) => number) => sheet.dots(sheet.inks.skin, tone);

function openEye(sheet: Sheet) {
  const { ctx, inks, random } = sheet;
  const look = (random() - 0.5) * 0.3;
  const wet = random() < 0.75;
  skinGround(sheet, (x, y) => 0.24 + 0.22 * clamp01(-0.2 - x) + 0.16 * clamp01(y - 0.5));
  // Coloured lid between the lashes and the fold
  sheet.flat(inks.extra, () => {
    ctx.moveTo(-0.86, 0.14);
    ctx.bezierCurveTo(-0.6, -0.5, 0.3, -0.86, 1.08, -0.3);
    ctx.lineTo(0.86, 0);
    ctx.bezierCurveTo(0.5, -0.5, -0.4, -0.5, -0.86, 0.14);
  });
  const almond = () => {
    ctx.moveTo(-0.88, 0.2);
    ctx.bezierCurveTo(-0.55, -0.42, 0.35, -0.62, 0.88, 0.02);
    ctx.bezierCurveTo(0.62, 0.42, 0.05, 0.56, -0.42, 0.32);
    ctx.bezierCurveTo(-0.6, 0.24, -0.74, 0.24, -0.88, 0.2);
    ctx.closePath();
  };
  sheet.solid(almond, inks.paper);
  ctx.save();
  ctx.beginPath();
  almond();
  ctx.clip();
  sheet.dots(inks.ink, (_x, y) => clamp01(0.2 - (y + 0.12) * 0.9) * 0.6);
  const [ix, iy, ir] = [0.04 + look, -0.03, 0.37];
  sheet.solid(ring(ctx, ix, iy, ir));
  sheet.flat(inks.iris, ring(ctx, ix, iy, ir * 0.87));
  sheet.solid(() => {
    for (let i = 0; i < 26; i++) {
      const angle = (i / 26) * TAU;
      const inner = ir * (0.56 + 0.12 * ((i * 7) % 5) / 5);
      ctx.moveTo(ix + Math.cos(angle - 0.05) * ir * 0.9, iy + Math.sin(angle - 0.05) * ir * 0.9);
      ctx.lineTo(ix + Math.cos(angle) * inner, iy + Math.sin(angle) * inner);
      ctx.lineTo(ix + Math.cos(angle + 0.05) * ir * 0.9, iy + Math.sin(angle + 0.05) * ir * 0.9);
      ctx.closePath();
    }
  });
  sheet.solid(ring(ctx, ix, iy, ir * 0.46));
  sheet.solid(() => {
    ring(ctx, ix - ir * 0.36, iy - ir * 0.36, ir * 0.27, ir * 0.2, -0.6)();
    ring(ctx, ix + ir * 0.4, iy + ir * 0.42, ir * 0.12, ir * 0.09, -0.6)();
  }, inks.paper);
  ctx.restore();
  // Pink corner, rims and lashes
  sheet.line([[-0.94, 0.24], [-0.6, -0.16], [-0.1, -0.4], [0.45, -0.36], [0.9, 0.0], [1.2, -0.16]], 0.17, [0.12, 0.02], 0.66);
  sheet.line([[-0.94, 0.2], [-0.72, 0.25], [-0.42, 0.33], [0.05, 0.45], [0.5, 0.36], [0.88, 0.02]], 0.045, [0.3, 0.6], 0.6);
  sheet.line([[-0.8, -0.2], [-0.4, -0.52], [0.15, -0.68], [0.7, -0.5], [1.1, -0.28]], 0.04, [0.1, 0.1]);
  const lashes: [number, number, number, number, number][] = [
    [-0.42, -0.24, -0.62, -0.58, 0.06], [-0.18, -0.36, -0.3, -0.76, 0.06], [0.1, -0.41, 0.07, -0.86, 0.07],
    [0.36, -0.38, 0.45, -0.86, 0.075], [0.58, -0.28, 0.82, -0.76, 0.08], [0.76, -0.15, 1.12, -0.58, 0.085], [0.9, -0.02, 1.36, -0.36, 0.09],
  ];
  for (const [x, y, tx, ty, w] of lashes) sheet.line([[x, y], [mix(x, tx, 0.5) + 0.05, mix(y, ty, 0.5) + 0.06], [tx, ty]], w, [1, 0.02], 0.05);
  for (const [x, y, tx, ty] of [[0.16, 0.44, 0.2, 0.58], [0.36, 0.41, 0.46, 0.56], [0.55, 0.33, 0.7, 0.48], [0.72, 0.2, 0.9, 0.32]]) {
    sheet.line([[x, y], [mix(x, tx, 0.5), mix(y, ty, 0.5)], [tx, ty]], 0.04, [1, 0.02], 0.05);
  }
  drawBrow(sheet, 0.12 + random() * 0.12);
  sheet.line([[-1.36, -0.75], [-1.24, -0.2], [-1.32, 0.4], [-1.5, 0.95]], 0.05, [0.1, 0.05]);
  if (wet) drawTear(sheet, -0.3 + look * 0.3, 0.68, 0.52);
}

function closedEye(sheet: Sheet) {
  const { ctx, inks, random } = sheet;
  skinGround(sheet, (x, y) => 0.24 + 0.22 * clamp01(-0.2 - x) + 0.14 * clamp01(y - 0.4));
  sheet.flat(inks.extra, () => {
    ctx.moveTo(-0.92, 0.02);
    ctx.bezierCurveTo(-0.55, -0.62, 0.5, -0.74, 0.98, -0.02);
    ctx.bezierCurveTo(0.5, 0.48, -0.42, 0.52, -0.92, 0.02);
    ctx.closePath();
  });
  sheet.dots(inks.ink, (x, y) => clamp01(0.05 - (y + 0.25) * 0.8 + x * 0.1) * 0.5, () => {
    ctx.moveTo(-0.92, 0.02);
    ctx.bezierCurveTo(-0.55, -0.62, 0.5, -0.74, 0.98, -0.02);
    ctx.bezierCurveTo(0.5, 0.48, -0.42, 0.52, -0.92, 0.02);
    ctx.closePath();
  });
  sheet.line([[-0.96, 0.0], [-0.6, 0.27], [-0.05, 0.39], [0.5, 0.29], [0.95, -0.06], [1.12, -0.18]], 0.15, [0.08, 0.05], 0.55);
  const lashes: Pair[][] = [
    [[-0.62, 0.24], [-0.72, 0.36], [-0.86, 0.44]], [[-0.36, 0.33], [-0.42, 0.5], [-0.56, 0.62]], [[-0.08, 0.38], [-0.09, 0.58], [-0.18, 0.74]],
    [[0.2, 0.37], [0.27, 0.58], [0.26, 0.78]], [[0.46, 0.3], [0.62, 0.49], [0.68, 0.69]], [[0.7, 0.16], [0.92, 0.31], [1.04, 0.5]], [[0.88, 0.02], [1.14, 0.1], [1.32, 0.24]],
  ];
  for (const lash of lashes) sheet.line(lash, 0.085, [1, 0.02], 0.05);
  sheet.line([[-0.86, -0.26], [-0.4, -0.55], [0.2, -0.62], [0.72, -0.46], [1.04, -0.2]], 0.045, [0.1, 0.1]);
  drawBrow(sheet, 0.02 + random() * 0.1);
  sheet.line([[-1.36, -0.75], [-1.22, -0.2], [-1.3, 0.4], [-1.5, 0.95]], 0.05, [0.1, 0.05]);
  drawTear(sheet, 0.36, 0.72, 0.46);
}

function lips(sheet: Sheet) {
  const { ctx, inks, random } = sheet;
  const open = 0.12 + random() * 0.2;
  skinGround(sheet, (x, y) => 0.22 + 0.3 * clamp01(y - 0.72) + 0.12 * clamp01(Math.abs(x) - 0.9));
  const top: Pair[] = [[-1.02, 0.02], [-0.62, -0.26], [-0.24, -0.47], [0, -0.38], [0.24, -0.47], [0.62, -0.26], [1.02, 0.02]];
  const bottom: Pair[] = [[1.02, 0.02], [0.72, 0.36 + open * 0.6], [0.3, 0.56 + open], [0, 0.6 + open], [-0.3, 0.56 + open], [-0.72, 0.36 + open * 0.6], [-1.02, 0.02]];
  const outer = () => {
    const [a, b] = [smooth(top), smooth(bottom)];
    tracePoints(ctx, [...a, ...b]);
    ctx.closePath();
  };
  const innerTop: Pair[] = [[-0.86, 0.03], [-0.4, -0.1], [0, -0.05], [0.4, -0.1], [0.86, 0.03]];
  const innerBottom: Pair[] = [[0.86, 0.03], [0.42, 0.08 + open * 1.05], [0, 0.12 + open * 1.2], [-0.42, 0.08 + open * 1.05], [-0.86, 0.03]];
  const gap = () => {
    tracePoints(ctx, [...smooth(innerTop), ...smooth(innerBottom)]);
    ctx.closePath();
  };
  sheet.flat(inks.lips, outer);
  sheet.dots(inks.ink, (x, y) => (y < 0 ? clamp01(0.42 + y * 1.1) : clamp01((y - 0.36 - open) * 1.6)) * 0.7 + 0.12 * clamp01(Math.abs(x) - 0.5), outer);
  sheet.solid(gap);
  // Teeth
  ctx.save();
  ctx.beginPath();
  gap();
  ctx.clip();
  sheet.solid(() => {
    ctx.moveTo(-0.7, -0.2);
    ctx.lineTo(0.7, -0.2);
    ctx.lineTo(0.62, 0.02);
    ctx.quadraticCurveTo(0, 0.1 + open * 0.85, -0.62, 0.02);
    ctx.closePath();
  }, inks.paper);
  for (const x of [-0.36, -0.13, 0.13, 0.36]) sheet.line([[x, -0.12], [x * 1.02, 0.0], [x * 0.98, 0.1 + open * 0.4]], 0.016, [0.6, 0.1], 0.1);
  ctx.restore();
  sheet.line(top, 0.07, [0.05, 0.05]);
  sheet.line(bottom, 0.1, [0.05, 0.05]);
  sheet.line(innerTop, 0.05, [0.05, 0.05]);
  sheet.line(innerBottom, 0.05, [0.05, 0.05]);
  // Shine
  sheet.solid(() => {
    ctx.moveTo(-0.5, 0.3 + open * 0.9);
    ctx.quadraticCurveTo(-0.28, 0.4 + open, -0.06, 0.41 + open);
    ctx.quadraticCurveTo(-0.26, 0.28 + open, -0.5, 0.3 + open * 0.9);
    ctx.closePath();
    ring(ctx, 0.12, 0.385 + open, 0.07, 0.034, -0.05)();
    ctx.moveTo(-0.42, -0.24);
    ctx.quadraticCurveTo(-0.3, -0.33, -0.18, -0.34);
    ctx.quadraticCurveTo(-0.26, -0.24, -0.42, -0.24);
    ctx.closePath();
  }, inks.paper);
  sheet.line([[-1.12, -0.12], [-1.17, 0.02], [-1.1, 0.16]], 0.05, [0.1, 0.1]);
  sheet.line([[1.12, -0.12], [1.17, 0.02], [1.1, 0.16]], 0.05, [0.1, 0.1]);
  sheet.line([[-0.42, 0.86 + open], [0, 0.96 + open], [0.42, 0.86 + open]], 0.055, [0.05, 0.05]);
  // Nose
  sheet.line([[-0.44, -0.92], [-0.36, -0.8], [-0.22, -0.82], [-0.1, -0.76], [0.02, -0.75]], 0.06, [0.1, 0.1], 0.4);
  sheet.line([[0.5, -1.04], [0.48, -0.86], [0.34, -0.78], [0.2, -0.82]], 0.06, [0.1, 0.1], 0.6);
  sheet.solid(ring(ctx, 0.86, -0.42, 0.04));
}

function phone(sheet: Sheet) {
  const { ctx, inks } = sheet;
  sheet.flat(inks.ground, () => ctx.rect(-6, -6, 12, 12));
  sheet.dots(inks.paper, (x, y) => clamp01(0.42 - (x * 0.5 + y) * 0.32));
  ctx.save();
  ctx.rotate(-0.32);
  const thick = 0.055;
  const outline = (trace: () => void, color: string, tone?: (x: number, y: number) => number) => {
    ctx.beginPath();
    trace();
    ctx.strokeStyle = inks.ink;
    ctx.lineWidth = thick * 2;
    ctx.lineJoin = 'round';
    ctx.stroke();
    if (color === inks.skin) {
      sheet.solid(trace, inks.paper);
      sheet.dots(inks.skin, tone ?? (() => 0.24), trace);
    } else {
      sheet.solid(trace, inks.paper);
      sheet.flat(color, trace);
    }
  };
  // Forearm and palm behind the receiver
  const arm = () => {
    ctx.moveTo(-0.5, -0.1);
    ctx.bezierCurveTo(-0.52, 0.42, -0.36, 0.6, -0.26, 0.86);
    ctx.lineTo(-0.3, 2.6);
    ctx.lineTo(0.44, 2.6);
    ctx.lineTo(0.3, 0.84);
    ctx.bezierCurveTo(0.5, 0.56, 0.56, 0.3, 0.5, -0.1);
    ctx.closePath();
  };
  outline(arm, inks.skin, (x) => 0.2 + 0.42 * clamp01(x * 1.6));
  sheet.line([[-0.2, 0.42], [-0.06, 0.6], [0.02, 0.84]], 0.045, [0.1, 0.05]);
  const cuff = () => {
    ctx.moveTo(-0.42, 1.0);
    ctx.quadraticCurveTo(0.02, 1.16, 0.46, 0.98);
    ctx.lineTo(0.66, 2.8);
    ctx.lineTo(-0.62, 2.8);
    ctx.closePath();
  };
  outline(cuff, inks.extra);
  sheet.line([[-0.44, 1.2], [0.02, 1.36], [0.48, 1.18]], 0.04, [0.3, 0.3]);
  for (const y of [1.28]) sheet.solid(ring(ctx, 0.3, y + 0.16, 0.05), inks.paper);
  // Coiled cord
  ctx.strokeStyle = inks.ink;
  ctx.lineCap = 'round';
  for (const [width, color] of [[0.13, inks.ink], [0.055, inks.paper]] as const) {
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.beginPath();
    for (let i = 0; i <= 150; i++) {
      const t = i / 150;
      const [x, y] = [0.98 + t * 0.35 + Math.sin(t * 40) * 0.13, 0.5 + t * 2.3 - Math.cos(t * 40) * 0.09];
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();
  }
  const receiver = () => {
    ctx.moveTo(-1.3, 0.1);
    ctx.bezierCurveTo(-1.34, -0.32, -1.0, -0.42, -0.62, -0.36);
    ctx.quadraticCurveTo(0, -0.28, 0.62, -0.36);
    ctx.bezierCurveTo(1.0, -0.42, 1.34, -0.32, 1.3, 0.1);
    ctx.lineTo(1.34, 0.42);
    ctx.quadraticCurveTo(1.04, 0.6, 0.74, 0.42);
    ctx.bezierCurveTo(0.76, 0.12, 0.62, 0.05, 0.42, 0.06);
    ctx.quadraticCurveTo(0, 0.12, -0.42, 0.06);
    ctx.bezierCurveTo(-0.62, 0.05, -0.76, 0.12, -0.74, 0.42);
    ctx.quadraticCurveTo(-1.04, 0.6, -1.34, 0.42);
    ctx.closePath();
  };
  outline(receiver, inks.lips);
  sheet.dots(inks.ink, (x, y) => clamp01(0.1 + y * 1.3 + 0.1 * Math.abs(x)) * 0.62, receiver);
  sheet.solid(() => {
    for (const side of [-1, 1]) {
      ctx.moveTo(side * 1.33, 0.3);
      ctx.quadraticCurveTo(side * 1.04, 0.46, side * 0.75, 0.3);
      ctx.lineTo(side * 0.75, 0.35);
      ctx.quadraticCurveTo(side * 1.04, 0.52, side * 1.33, 0.36);
      ctx.closePath();
    }
  });
  sheet.solid(() => {
    ctx.moveTo(-1.14, -0.1);
    ctx.quadraticCurveTo(-1.02, -0.3, -0.68, -0.27);
    ctx.quadraticCurveTo(-0.96, -0.2, -1.04, -0.02);
    ctx.closePath();
    ctx.moveTo(0.66, -0.25);
    ctx.quadraticCurveTo(0.92, -0.3, 1.04, -0.2);
    ctx.quadraticCurveTo(0.9, -0.2, 0.66, -0.2);
    ctx.closePath();
  }, inks.paper);
  // Fingers that curl over the handle
  for (const [x, top, tip, wide, lean] of [[0.44, -0.5, 0.1, 0.125, 0.1], [0.17, -0.58, 0.2, 0.135, 0.04], [-0.11, -0.58, 0.21, 0.135, -0.03], [-0.38, -0.5, 0.13, 0.12, -0.1]]) {
    ctx.save();
    ctx.translate(x, 0);
    ctx.rotate(lean);
    const finger = () => ctx.roundRect(-wide, top, wide * 2, tip - top, wide);
    outline(finger, inks.skin, (dx) => 0.16 + 0.5 * clamp01((dx - 0.02) * 5));
    sheet.line([[-wide * 0.5, top + 0.2], [0, top + 0.225], [wide * 0.5, top + 0.2]], 0.028, [0.1, 0.1]);
    const nail = () => {
      ctx.moveTo(-wide * 0.66, tip - 0.2);
      ctx.quadraticCurveTo(0, tip - 0.28, wide * 0.66, tip - 0.2);
      ctx.bezierCurveTo(wide * 0.74, tip + 0.02, wide * 0.3, tip + 0.1, 0, tip + 0.11);
      ctx.bezierCurveTo(-wide * 0.3, tip + 0.1, -wide * 0.74, tip + 0.02, -wide * 0.66, tip - 0.2);
      ctx.closePath();
    };
    ctx.beginPath();
    nail();
    ctx.strokeStyle = inks.ink;
    ctx.lineWidth = 0.05;
    ctx.stroke();
    sheet.solid(nail, inks.paper);
    sheet.flat(inks.extra, nail);
    sheet.solid(ring(ctx, -wide * 0.24, tip - 0.1, wide * 0.13, 0.05, 0.1), inks.paper);
    ctx.restore();
  }
  ctx.restore();
}

function hair(sheet: Sheet) {
  const { ctx, inks, random } = sheet;
  sheet.flat(inks.ground, () => ctx.rect(-6, -6, 12, 12));
  const roll = random() * 0.5;
  /** Edge `k` of the locks, from the crown at the upper left to the tips at the lower right. */
  const strand = (k: number): Pair[] =>
    Array.from({ length: 10 }, (_, i) => {
      const t = i / 9;
      const x = -2.3 + t * 4.6;
      const spread = 0.35 + 0.65 * Math.sin(t * Math.PI * 0.9 + 0.2);
      return [x, Math.sin(x * 1.75 + roll + k * 0.1) * 0.42 + x * 0.12 + (k - 0.42) * 1.9 * spread] as Pair;
    });
  const between = (a: number, b: number) => () => {
    tracePoints(ctx, [...smooth(strand(a)), ...smooth(strand(b)).reverse()]);
    ctx.closePath();
  };
  sheet.dots(inks.paper, (x, y) => clamp01(0.5 - Math.abs(y + 0.1 * x) * 0.3) * 0.7);
  sheet.solid(between(0, 1), inks.paper);
  sheet.flat(inks.hair, between(0, 1));
  const locks = 6;
  for (let i = 0; i < locks; i++) {
    const [a, b] = [i / locks, (i + 1) / locks];
    sheet.dots(inks.ink, (x) => clamp01(0.1 + 0.55 * Math.sin(x * 1.75 + roll + 1.2 + i * 0.3)) * 0.65, between(mix(a, b, 0.55), b));
    // Shine follows the crest of every wave
    const shine = (from: number, to: number) => () => {
      const [up, down] = [smooth(strand(mix(a, b, 0.24))), smooth(strand(mix(a, b, 0.5)))];
      const n = up.length - 1;
      const [s, e] = [Math.round(from * n), Math.round(to * n)];
      const points: Point[] = [];
      for (let j = s; j <= e; j++) points.push(up[j]);
      for (let j = e; j >= s; j--) {
        const w = Math.sin(((j - s) / (e - s)) * Math.PI);
        points.push({ x: up[j].x, y: mix(up[j].y, down[j].y, w) });
      }
      tracePoints(ctx, points);
      ctx.closePath();
    };
    sheet.solid(shine(0.2 + i * 0.015, 0.4 + i * 0.01), inks.paper);
    sheet.solid(shine(0.62 + i * 0.01, 0.76 + i * 0.01), inks.paper);
  }
  for (let i = 0; i <= locks; i++) {
    sheet.line(strand(i / locks), i === 0 || i === locks ? 0.13 : 0.1, [0.4, 0.2], 0.35 + (i % 3) * 0.15);
    if (i < locks) sheet.line(strand((i + 0.72) / locks).slice(1 + (i % 3), 7 + (i % 3)), 0.045, [0.05, 0.05]);
  }
  // Ribbon
  const bx = -0.3;
  const by = Math.sin(bx * 1.75 + roll) * 0.42 - 0.56;
  ctx.save();
  ctx.translate(bx, by + 0.1);
  ctx.rotate(-0.25);
  const bow = () => {
    for (const side of [-1, 1]) {
      ctx.moveTo(0, 0);
      ctx.bezierCurveTo(side * 0.24, -0.4, side * 0.72, -0.42, side * 0.66, -0.06);
      ctx.bezierCurveTo(side * 0.74, 0.3, side * 0.24, 0.3, 0, 0);
      ctx.closePath();
    }
  };
  const tails = () => {
    for (const side of [-1, 1]) {
      ctx.moveTo(side * 0.02, 0.02);
      ctx.quadraticCurveTo(side * 0.18, 0.3, side * 0.44, 0.62);
      ctx.lineTo(side * 0.2, 0.58);
      ctx.lineTo(side * 0.14, 0.78);
      ctx.quadraticCurveTo(side * 0.02, 0.4, -side * 0.04, 0.05);
      ctx.closePath();
    }
  };
  ctx.lineJoin = 'round';
  for (const trace of [tails, bow, ring(ctx, 0, 0, 0.13, 0.15)]) {
    ctx.beginPath();
    trace();
    ctx.strokeStyle = inks.ink;
    ctx.lineWidth = 0.11;
    ctx.stroke();
    sheet.solid(trace, inks.paper);
    sheet.flat(inks.lips, trace);
    sheet.dots(inks.ink, (_x, y) => clamp01(0.05 + y * 1.4) * 0.6, trace);
  }
  for (const side of [-1, 1]) {
    sheet.line([[side * 0.14, -0.03], [side * 0.3, -0.12], [side * 0.46, -0.13]], 0.05, [1, 0.05], 0.05);
    sheet.line([[side * 0.14, 0.05], [side * 0.28, 0.08], [side * 0.4, 0.06]], 0.04, [1, 0.05], 0.05);
  }
  ctx.restore();
}

function burst(sheet: Sheet) {
  const { ctx, inks, random } = sheet;
  const reach = Math.hypot(sheet.halfW, sheet.halfH) * 1.2 + 0.4;
  const spin = random() * TAU;
  sheet.flat(inks.ground, () => ctx.rect(-6, -6, 12, 12));
  sheet.dots(inks.paper, (x, y) => clamp01(1.05 - Math.hypot(x, y) * 0.5) * 0.75);
  sheet.solid(() => {
    for (let i = 0; i < 26; i++) {
      const angle = spin + ((i + (random() - 0.5) * 0.6) / 26) * TAU;
      const [w, start] = [0.012 + random() * 0.035, 1.05 + random() * 0.35];
      ctx.moveTo(Math.cos(angle) * start, Math.sin(angle) * start);
      ctx.lineTo(Math.cos(angle - w) * reach * 1.4, Math.sin(angle - w) * reach * 1.4);
      ctx.lineTo(Math.cos(angle + w) * reach * 1.4, Math.sin(angle + w) * reach * 1.4);
      ctx.closePath();
    }
  });
  const points = 11;
  const rolls = Array.from({ length: points * 2 }, random);
  const star = (outer: number, inner: number) => () => {
    for (let i = 0; i < points * 2; i++) {
      const angle = spin + ((i + (rolls[i] - 0.5) * 0.5) / (points * 2)) * TAU;
      const r = i % 2 === 0 ? outer * (0.82 + rolls[(i * 5) % (points * 2)] * 0.4) : inner * (0.92 + rolls[i] * 0.16);
      const [x, y] = [Math.cos(angle) * r * 1.12, Math.sin(angle) * r];
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.closePath();
  };
  // Smoke behind the star
  const puffs = Array.from({ length: 9 }, (_, i) => {
    const angle = spin + 0.35 + (i / 9) * TAU;
    return [Math.cos(angle) * 0.86, Math.sin(angle) * 0.76, 0.24 + random() * 0.12] as const;
  });
  const smoke = (grow: number) => () => puffs.forEach(([x, y, r]) => ring(ctx, x, y, r + grow)());
  sheet.solid(smoke(0.05));
  sheet.solid(smoke(0), inks.paper);
  sheet.dots(inks.ink, (x, y) => clamp01(0.1 + (x + y) * 0.35) * 0.6, smoke(0));
  ctx.lineJoin = 'miter';
  sheet.solid(star(1.12, 0.66));
  sheet.solid(star(1.0, 0.6), inks.paper);
  sheet.flat(inks.lips, star(1.0, 0.6));
  sheet.solid(star(0.74, 0.46), inks.paper);
  sheet.flat(inks.flash, star(0.74, 0.46));
  sheet.dots(inks.lips, (x, y) => clamp01((Math.hypot(x, y) - 0.3) * 1.5) * 0.75, star(0.74, 0.46));
  sheet.solid(star(0.36, 0.2), inks.paper);
}

/** Each close-up with its own zoom and the height of its middle. */
const CLOSE_UPS: readonly { draw: (sheet: Sheet) => void; zoom: number; drop: number }[] = [
  { draw: openEye, zoom: 0.84, drop: 0.12 },
  { draw: burst, zoom: 0.96, drop: 0 },
  { draw: closedEye, zoom: 0.84, drop: 0.08 },
  { draw: phone, zoom: 0.84, drop: -0.1 },
  { draw: hair, zoom: 1, drop: 0 },
  { draw: lips, zoom: 0.94, drop: 0.02 },
];

// scheme-mode: semantic — the lighter of bg and the strongest foreground is the paper, the darker one the ink; flats by hue
export const halftoneEyeCloseups: PatternGenerator = {
  name: 'halftone-eye-closeups',
  displayName: 'Halftone Eye Close-Ups',
  description:
    'Huge close-ups in coarse print dots: a crying eye, open lips, a hand on a telephone receiver, a wave of hair with a ribbon and an exploding star, in comic panels with thick ink lines. Pop art, Ben-Day halftone.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { rand, width, height } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const cropSize = getParam(options, paramDefs, 'cropSize');
    const dotSize = getParam(options, paramDefs, 'dotSize');
    const inkShift = getParam(options, paramDefs, 'inkShift');
    const granularity = getParam(options, paramDefs, 'granularity');
    const whole = forkRand(rand);
    const placeOf = forkPlaces(rand);

    const strongest = fgColors.reduce((best, color) => (contrastRatio(color, bg) > contrastRatio(best, bg) ? color : best));
    const night = contrastRatio(bg, '#ffffff') > contrastRatio(bg, '#000000');
    const [paper, ink] = night ? [strongest, bg] : [bg, strongest];
    const clear = withoutColor(fgColors, strongest).filter((color) => contrastRatio(color, ink) >= 1.7 && contrastRatio(color, paper) >= 1.15);
    const few = clear.length === 0;
    const pool = few ? [lerpColor(paper, ink, 0.2), lerpColor(paper, ink, 0.45)] : [...new Set(clear)];
    const warm = hasWarmth(pool);
    const lipColor = warm ? nearestHue(pool, 4) : pool[Math.floor(whole() * pool.length)];
    const rest = withoutColor(pool, lipColor);
    const skinColor = few ? ink : warm ? nearestHue(rest, 14) : contrastingColor(paper, [...rest].sort((a, b) => contrastRatio(a, paper) - contrastRatio(b, paper)), 1.3);

    const unit = Math.min(width, height) / granularity;
    const [stepX, stepY] = [PANEL_W * cropSize * unit, PANEL_H * cropSize * unit];
    const gutter = Math.max(2.5, GUTTER * unit);
    const pitch = Math.max(5, 0.024 * dotSize * Math.hypot(unit, 160));
    const shift = inkShift * Math.min(0.014 * unit, pitch * 0.7);
    const shiftAngle = whole() * TAU;
    const [shiftX, shiftY] = [Math.cos(shiftAngle) * shift, Math.sin(shiftAngle) * shift];
    const screens = [0.26, 0.78, 1.31, 0].map((angle) => angle + 0.05);

    ctx.fillStyle = night ? ink : paper;
    ctx.fillRect(0, 0, width, height);

    const slideX = whole();
    const slideY = whole();
    const kindStart = Math.floor(whole() * 6);
    const turn = whole() < 0.5 ? 1 : -1;
    const rowEdge = (row: number) => height / 2 + (row + slideY + (placeOf(0, row)() - 0.5) * 0.22) * stepY;
    const colEdge = (row: number, col: number) => width / 2 + (col + slideX + row * 0.37 + (placeOf(1, row, col)() - 0.5) * 0.46) * stepX;
    const rows = Math.ceil(height / stepY / 2) + 2;
    const cols = Math.ceil(width / stepX / 2) + 2;

    for (let row = -rows; row <= rows; row++) {
      const [top, bottom] = [rowEdge(row) + gutter / 2, rowEdge(row + 1) - gutter / 2];
      if (bottom < 0 || top > height) continue;
      const lean = Math.floor(row * 0.37);
      for (let col = -cols - lean - 1; col <= cols - lean; col++) {
        const [left, right] = [colEdge(row, col) + gutter / 2, colEdge(row, col + 1) - gutter / 2];
        if (right < 0 || left > width) continue;
        const random = placeOf(2, row, col);
        const [flip, zoomRoll, ground, hairRoll, irisRoll, extraRoll] = Array.from({ length: 6 }, random);
        const kind = (((col * turn + row * 3 + kindStart) % 6) + 6) % 6;
        const [w, h] = [right - left, bottom - top];
        const { draw, zoom, drop } = CLOSE_UPS[kind];
        const scale = Math.max(w / 2.6, h / 2.05) * zoom * mix(0.98, 1.1, zoomRoll);
        const mirror = flip < 0.5 ? -1 : 1;
        const pickFrom = (colors: readonly string[], roll: number) => colors[Math.floor(roll * colors.length)];
        const others = withoutColor(rest, skinColor);
        const groundColor = pickFrom(others, ground);
        const inks: Inks = {
          ink,
          paper,
          skin: skinColor,
          lips: lipColor,
          hair: pickFrom(withoutColor(rest, groundColor), hairRoll),
          flash: nearestHue(withoutColor(rest, groundColor), 48),
          iris: pickFrom(others, irisRoll),
          ground: groundColor,
          extra: pickFrom(withoutColor(others, pickFrom(others, irisRoll)), extraRoll),
        };
        ctx.save();
        ctx.beginPath();
        ctx.rect(left, top, w, h);
        ctx.fillStyle = paper;
        ctx.fill();
        ctx.clip();
        ctx.translate((left + right) / 2, (top + bottom) / 2 + drop * scale);
        ctx.scale(scale * mirror, scale);
        const onColorPlate = (draw: () => void) => {
          ctx.save();
          const { a, b, c, d, e, f } = ctx.getTransform();
          ctx.setTransform(a, b, c, d, e + shiftX, f + shiftY);
          draw();
          ctx.restore();
        };
        draw({
          ctx,
          inks,
          random,
          halfW: w / 2 / scale,
          halfH: h / 2 / scale,
          flat: (color, trace) =>
            onColorPlate(() => {
              ctx.fillStyle = color;
              ctx.beginPath();
              trace();
              ctx.fill();
            }),
          dots: (color, tone, trace) =>
            onColorPlate(() => {
              ctx.beginPath();
              if (trace) {
                trace();
                ctx.clip();
              }
              const matrix = ctx.getTransform();
              const inverse = matrix.inverse();
              const angle = screens[color === ink ? 1 : color === skinColor ? 0 : color === paper ? 3 : 2];
              const [cos, sin] = [Math.cos(angle) * pitch, Math.sin(angle) * pitch];
              // The screen is one lattice over the whole canvas, as on a real print.
              const [cx, cy] = [(left + right) / 2 - width / 2, (top + bottom) / 2 - height / 2];
              const [mi, mj] = [(cx * cos + cy * sin) / (pitch * pitch), (-cx * sin + cy * cos) / (pitch * pitch)];
              const span = Math.hypot(w, h) / 2 / pitch + 1;
              ctx.setTransform(1, 0, 0, 1, 0, 0);
              ctx.fillStyle = color;
              ctx.beginPath();
              for (let j = Math.floor(mj - span); j <= mj + span; j++) {
                for (let i = Math.floor(mi - span); i <= mi + span; i++) {
                  const [x, y] = [width / 2 + i * cos - j * sin, height / 2 + i * sin + j * cos];
                  if (x < left - pitch || x > right + pitch || y < top - pitch || y > bottom + pitch) continue;
                  const share = tone(inverse.a * x + inverse.c * y + inverse.e, inverse.b * x + inverse.d * y + inverse.f);
                  if (share < 0.012) continue;
                  const r = pitch * Math.sqrt(Math.min(0.8, share) / Math.PI);
                  ctx.moveTo(x + r, y);
                  ctx.arc(x, y, r, 0, TAU);
                }
              }
              ctx.fill();
            }),
          line: (knots, lineWidth, heads, swell) => {
            ctx.fillStyle = ink;
            ctx.beginPath();
            traceInk(ctx, knots, Math.max(lineWidth, 1.6 / scale), heads, swell);
            ctx.fill();
          },
          solid: (trace, color = ink) => {
            ctx.fillStyle = color;
            ctx.beginPath();
            trace();
            ctx.fill();
          },
        });
        ctx.restore();
        ctx.strokeStyle = ink;
        ctx.lineWidth = Math.max(1.5, 0.011 * unit);
        ctx.strokeRect(left, top, w, h);
      }
    }
  },
};
