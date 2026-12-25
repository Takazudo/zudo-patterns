import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  contrastRatio,
  getParam,
  getStaticParamKeys,
  lerpColor,
  randomizeDefaults,
  withAlpha,
} from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, enterVisibleFrame, forkPlaces, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'monkeySize', label: 'Monkey Size', min: 0.75, max: 1.35, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'steam', label: 'Steam', min: 0.25, max: 1, step: 0.05, defaultValue: 0.6 },
  { type: 'slider', key: 'snowfall', label: 'Snowfall', min: 0.2, max: 1, step: 0.05, defaultValue: 0.55 },
  granularityParam({ min: 0.8 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const clamp01 = (value: number) => Math.max(0, Math.min(1, value));
const pick = <T,>(items: readonly T[], roll: number): T => items[Math.min(items.length - 1, Math.floor(roll * items.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);

function poly(ctx: Ctx, color: string, points: readonly Dot[]) {
  ctx.fillStyle = color;
  ctx.beginPath();
  for (const [x, y] of points) ctx.lineTo(x, y);
  ctx.closePath();
  ctx.fill();
}

function box(ctx: Ctx, color: string, x: number, y: number, w: number, h: number, r = 0) {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
  ctx.fill();
}

function disc(ctx: Ctx, color: string, x: number, y: number, rx: number, ry = rx, turn = 0) {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.ellipse(x, y, rx, ry, turn, 0, TAU);
  ctx.fill();
}

function shape(ctx: Ctx, color: string, trace: () => void) {
  ctx.fillStyle = color;
  ctx.beginPath();
  trace();
  ctx.closePath();
  ctx.fill();
}

function line(ctx: Ctx, color: string, width: number, trace: () => void) {
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.beginPath();
  trace();
  ctx.stroke();
}

/** Closed outline made of leaning locks of fur. Points run clockwise. */
function fur(ctx: Ctx, color: string, points: readonly Dot[], lock: number, flatEnd = false) {
  shape(ctx, color, () => {
    ctx.moveTo(...points[0]);
    const last = flatEnd ? points.length - 1 : points.length;
    for (let i = 0; i < last; i++) {
      const [a, b] = [points[i], points[(i + 1) % points.length]];
      const [dx, dy] = [b[0] - a[0], b[1] - a[1]];
      ctx.quadraticCurveTo(a[0] + dx * 0.72 + dy * lock, a[1] + dy * 0.72 - dx * lock, b[0], b[1]);
    }
    if (flatEnd) {
      const [a, b] = [points[points.length - 1], points[0]];
      ctx.quadraticCurveTo((a[0] + b[0]) / 2, Math.max(a[1], b[1]) + 0.1, b[0], b[1]);
    }
  });
}

/** Points on an ellipse; `cheek` widens the lower half. */
function oval(cx: number, cy: number, rx: number, ry: number, count: number, from = 0, to = 1, cheek = 0): Dot[] {
  return Array.from({ length: count }, (_, i) => {
    const a = Math.PI + mix(from, to, i / (to - from === 1 ? count : count - 1)) * TAU;
    return [cx + Math.cos(a) * rx * (1 + cheek * Math.max(0, Math.sin(a))), cy + Math.sin(a) * ry] as const;
  });
}

// ── Monkeys. The waterline is y = 0 and a body is about 1 wide. ─────────────

interface Coat {
  fur: string;
  shade: string;
  light: string;
  skin: string;
  blush: string;
  ink: string;
  snow: string;
  snowShade: string;
  towel: string;
  stripe: string;
}

type Hat = 'snow' | 'towel' | 'none';

function drawHat(ctx: Ctx, coat: Coat, hat: Hat, top: number, wide: number) {
  if (hat === 'snow') {
    shape(ctx, coat.snowShade, () => {
      ctx.moveTo(-wide, top + 0.115);
      ctx.bezierCurveTo(-wide * 0.95, top - 0.11, wide * 0.95, top - 0.11, wide, top + 0.115);
      for (let i = 4; i > 0; i--) ctx.quadraticCurveTo(wide * (-1 + (i - 0.5) * 0.5), top + (i % 2 ? 0.17 : 0.13), wide * (-1 + (i - 1) * 0.5), top + (i === 1 ? 0.115 : 0.07));
    });
    shape(ctx, coat.snow, () => {
      ctx.moveTo(-wide * 0.98, top + 0.09);
      ctx.bezierCurveTo(-wide * 0.9, top - 0.115, wide * 0.9, top - 0.115, wide * 0.98, top + 0.09);
      ctx.quadraticCurveTo(wide * 0.45, top + 0.015, 0, top + 0.07);
      ctx.quadraticCurveTo(-wide * 0.5, top + 0.1, -wide * 0.98, top + 0.09);
    });
  } else if (hat === 'towel') {
    ctx.save();
    ctx.translate(0, top + 0.02);
    ctx.rotate(-0.07);
    box(ctx, coat.stripe, -wide * 0.94, -0.012, wide * 1.88, 0.085, 0.03);
    box(ctx, coat.towel, -wide * 0.94, -0.085, wide * 1.88, 0.085, 0.034);
    for (const x of [-0.62, 0.42]) box(ctx, coat.stripe, wide * x, -0.085, wide * 0.17, 0.085);
    line(ctx, coat.shade, 0.01, () => {
      ctx.moveTo(-wide * 0.9, 0);
      ctx.lineTo(wide * 0.9, 0);
    });
    ctx.restore();
  }
}

/** Eye under a heavy lid; `open` from 0 (asleep) to 1. */
function drawEye(ctx: Ctx, coat: Coat, x: number, y: number, r: number, open: number) {
  if (open > 0.2) {
    ctx.fillStyle = coat.ink;
    ctx.beginPath();
    ctx.ellipse(x, y, r * 0.72, r * mix(0.5, 1.1, open), 0, 0, Math.PI);
    ctx.fill();
    disc(ctx, coat.snow, x + r * 0.22, y + r * 0.26, r * 0.17);
  }
  line(ctx, coat.ink, r * 0.4, () => {
    const dip = open > 0.2 ? 0 : r * 0.62;
    ctx.moveTo(x - r * 1.15, y + (open > 0.2 ? r * 0.12 : 0));
    ctx.quadraticCurveTo(x, y + dip * 1.4 - (open > 0.2 ? r * 0.2 : 0), x + r * 1.15, y + (open > 0.2 ? r * 0.12 : 0));
  });
}

/** Head seen from the front, chin near y = 0, about 0.64 wide. */
function drawHead(ctx: Ctx, coat: Coat, hat: Hat, open: number, baby: boolean) {
  for (const s of [-1, 1]) {
    disc(ctx, coat.fur, s * 0.285, -0.28, 0.072, 0.088);
    disc(ctx, coat.blush, s * 0.292, -0.275, 0.044, 0.058);
  }
  fur(ctx, coat.fur, oval(0, -0.27, 0.285, 0.27, 19, 0, 1, 0.16), 0.36);
  // Pale ruff around the face
  fur(ctx, coat.light, oval(0, -0.235, 0.222, 0.222, 17, 0, 1, 0.14), 0.3);
  const face = () => {
    ctx.moveTo(0, -0.385);
    ctx.bezierCurveTo(0.05, -0.44, 0.17, -0.42, 0.178, -0.32);
    ctx.bezierCurveTo(0.186, -0.24, 0.125, -0.215, 0.13, -0.15);
    ctx.bezierCurveTo(0.135, -0.05, 0.06, -0.025, 0, -0.025);
    ctx.bezierCurveTo(-0.06, -0.025, -0.135, -0.05, -0.13, -0.15);
    ctx.bezierCurveTo(-0.125, -0.215, -0.186, -0.24, -0.178, -0.32);
    ctx.bezierCurveTo(-0.17, -0.42, -0.05, -0.44, 0, -0.385);
  };
  shape(ctx, coat.skin, face);
  for (const s of [-1, 1]) disc(ctx, coat.blush, s * 0.098, -0.292, 0.062, 0.05, s * 0.25);
  // Muzzle
  shape(ctx, coat.blush, () => {
    ctx.moveTo(0, -0.24);
    ctx.bezierCurveTo(0.04, -0.235, 0.05, -0.19, 0.092, -0.155);
    ctx.bezierCurveTo(0.125, -0.09, 0.06, -0.048, 0, -0.048);
    ctx.bezierCurveTo(-0.06, -0.048, -0.125, -0.09, -0.092, -0.155);
    ctx.bezierCurveTo(-0.05, -0.19, -0.04, -0.235, 0, -0.24);
  });
  line(ctx, coat.ink, 0.015, () => {
    for (const s of [-1, 1]) {
      ctx.moveTo(s * 0.012, -0.168);
      ctx.lineTo(s * 0.032, -0.18);
    }
    ctx.moveTo(-0.068, -0.112);
    ctx.quadraticCurveTo(-0.04, -0.086, 0, -0.092);
    ctx.quadraticCurveTo(0.04, -0.086, 0.068, -0.112);
  });
  const size = baby ? 0.05 : 0.041;
  for (const s of [-1, 1]) drawEye(ctx, coat, s * 0.09, -0.288, size, open);
  if (!baby) {
    line(ctx, coat.shade, 0.012, () => {
      for (const s of [-1, 1]) {
        ctx.moveTo(s * 0.052, -0.368);
        ctx.quadraticCurveTo(s * 0.1, -0.392, s * 0.142, -0.345);
      }
    });
  }
  if (hat === 'none') {
    line(ctx, coat.shade, 0.014, () => {
      for (const [x, y] of [[-0.06, -0.5], [0, -0.515], [0.06, -0.5]]) {
        ctx.moveTo(x, y);
        ctx.lineTo(x * 0.75, y + 0.055);
      }
    });
  }
  drawHat(ctx, coat, hat, -0.54, baby ? 0.17 : 0.2);
}

/** Head in profile that looks to the right, neck near the origin. */
function drawProfile(ctx: Ctx, coat: Coat, hat: Hat, open: number) {
  fur(ctx, coat.fur, oval(0, -0.25, 0.28, 0.265, 18), 0.36);
  fur(ctx, coat.light, oval(0.09, -0.235, 0.18, 0.21, 14), 0.3);
  shape(ctx, coat.skin, () => {
    ctx.moveTo(0.1, -0.4);
    ctx.quadraticCurveTo(0.2, -0.43, 0.262, -0.37);
    ctx.quadraticCurveTo(0.262, -0.31, 0.285, -0.27);
    ctx.quadraticCurveTo(0.37, -0.24, 0.392, -0.18);
    ctx.quadraticCurveTo(0.395, -0.13, 0.36, -0.115);
    ctx.quadraticCurveTo(0.34, -0.06, 0.25, -0.055);
    ctx.quadraticCurveTo(0.13, -0.06, 0.1, -0.17);
    ctx.quadraticCurveTo(0.05, -0.29, 0.1, -0.4);
  });
  shape(ctx, coat.blush, () => {
    ctx.moveTo(0.275, -0.275);
    ctx.quadraticCurveTo(0.37, -0.24, 0.392, -0.18);
    ctx.quadraticCurveTo(0.395, -0.13, 0.36, -0.115);
    ctx.quadraticCurveTo(0.34, -0.06, 0.25, -0.055);
    ctx.quadraticCurveTo(0.2, -0.16, 0.275, -0.275);
  });
  line(ctx, coat.ink, 0.015, () => {
    ctx.moveTo(0.363, -0.205);
    ctx.lineTo(0.35, -0.188);
    ctx.moveTo(0.36, -0.117);
    ctx.quadraticCurveTo(0.31, -0.105, 0.272, -0.125);
  });
  drawEye(ctx, coat, 0.21, -0.292, 0.04, open);
  disc(ctx, coat.blush, -0.05, -0.27, 0.045, 0.06);
  line(ctx, coat.shade, 0.014, () => {
    ctx.arc(-0.05, -0.27, 0.055, 1.6, 5.2);
  });
  ctx.save();
  ctx.translate(-0.01, 0);
  drawHat(ctx, coat, hat, -0.515, 0.19);
  ctx.restore();
}

function furMarks(ctx: Ctx, color: string, marks: readonly Dot[], lean = 0) {
  line(ctx, color, 0.015, () => {
    for (const [x, y] of marks) {
      ctx.moveTo(x, y);
      ctx.quadraticCurveTo(x * 1.03 + lean, y + 0.04, x * 0.97 + lean, y + 0.08);
    }
  });
}

/** Arm from the shoulder over the elbow to a bare hand. */
function drawArm(ctx: Ctx, coat: Coat, from: Dot, elbow: Dot, hand: Dot, thick = 0.13) {
  line(ctx, coat.shade, thick * 1.18, () => {
    ctx.moveTo(...from);
    ctx.quadraticCurveTo(...elbow, ...hand);
  });
  disc(ctx, coat.fur, from[0], from[1], thick * 0.62);
  line(ctx, coat.fur, thick, () => {
    ctx.moveTo(...from);
    ctx.quadraticCurveTo(...elbow, ...hand);
  });
  const way = Math.atan2(hand[1] - elbow[1], hand[0] - elbow[0]);
  const [hx, hy] = [hand[0] + Math.cos(way) * thick * 0.5, hand[1] + Math.sin(way) * thick * 0.5];
  disc(ctx, coat.skin, hx, hy, thick * 0.52, thick * 0.42, way);
  line(ctx, coat.skin, thick * 0.24, () => {
    for (const a of [-0.55, 0, 0.55]) {
      ctx.moveTo(hx, hy);
      ctx.lineTo(hx + Math.cos(way + a) * thick * 0.85, hy + Math.sin(way + a) * thick * 0.85);
    }
  });
}

const frontBody = (rx: number, ry: number) => oval(0, 0.03, rx, ry, 17, 0, 0.5);

function drawSoaker(ctx: Ctx, coat: Coat, hat: Hat, own: readonly number[], child: Coat | undefined) {
  if (child) {
    ctx.save();
    ctx.translate(0.33, -0.33);
    ctx.rotate(0.16);
    ctx.scale(0.66, 0.66);
    fur(ctx, child.fur, oval(0, 0.1, 0.26, 0.3, 12), 0.34);
    drawHead(ctx, child, 'none', 1, true);
    ctx.restore();
  }
  fur(ctx, coat.fur, frontBody(0.47, 0.5), 0.3, true);
  if (child) {
    for (const x of [0.2, 0.42]) disc(ctx, child.skin, x, -0.31 + (x - 0.2) * 0.3, 0.036, 0.028);
  }
  fur(ctx, coat.light, oval(0, 0.04, 0.24, 0.3, 11, 0, 0.5), 0.3, true);
  furMarks(ctx, coat.shade, [[-0.36, -0.2], [-0.29, -0.13], [-0.4, -0.08], [0.36, -0.2], [0.29, -0.13], [0.4, -0.08], [-0.06, -0.09], [0.05, -0.06]]);
  const tilt = (own[2] - 0.5) * 0.24;
  if (own[3] < 0.3 && !child) {
    ctx.save();
    ctx.translate(0, -0.33);
    ctx.rotate(0.16);
    drawHead(ctx, coat, hat, 0, false);
    ctx.restore();
    drawArm(ctx, coat, [0.34, 0.02], [0.4, -0.16], [0.21, -0.32], 0.12);
  } else {
    ctx.save();
    ctx.translate(0, -0.33);
    ctx.rotate(tilt);
    drawHead(ctx, coat, hat, own[4] < 0.45 ? 0 : 0.6, false);
    ctx.restore();
  }
}

/** Mother wading to the right with a baby on her back; about 1.35 wide. */
function drawWader(ctx: Ctx, coat: Coat, child: Coat, hat: Hat) {
  const back: Dot[] = [[-0.62, 0.03], [-0.62, -0.08], [-0.57, -0.2], [-0.47, -0.29], [-0.35, -0.34], [-0.22, -0.36], [-0.09, -0.37], [0.04, -0.38], [0.16, -0.4], [0.27, -0.38], [0.37, -0.31], [0.44, -0.2], [0.48, -0.08], [0.48, 0.03]];
  // The baby lies on the back and looks at us.
  ctx.save();
  ctx.translate(-0.2, -0.33);
  ctx.rotate(-0.06);
  ctx.scale(0.62, 0.62);
  fur(ctx, child.fur, [[-0.52, 0.2], [-0.5, 0.02], [-0.4, -0.12], [-0.24, -0.2], [-0.05, -0.2], [0.14, -0.12], [0.28, 0.02], [0.3, 0.2]], 0.32, true);
  ctx.translate(0.05, 0.02);
  drawHead(ctx, child, 'none', 1, true);
  ctx.restore();
  fur(ctx, coat.fur, back, 0.3, true);
  for (const x of [-0.31, -0.04]) disc(ctx, child.skin, x, -0.325, 0.036, 0.026);
  furMarks(ctx, coat.shade, [[-0.48, -0.17], [-0.36, -0.2], [-0.42, -0.08], [-0.2, -0.19], [-0.08, -0.13], [0.08, -0.2], [0.2, -0.1]], -0.03);
  ctx.save();
  ctx.translate(0.36, -0.2);
  drawProfile(ctx, coat, hat, 0.6);
  ctx.restore();
}

/** Two monkeys, 1.6 wide: the left one combs the fur of the right one. */
function drawGrooming(ctx: Ctx, coat: Coat, friend: Coat, hat: Hat) {
  ctx.save();
  ctx.translate(0.3, 0);
  fur(ctx, friend.fur, frontBody(0.46, 0.5), 0.3, true);
  fur(ctx, friend.light, oval(0.03, 0.04, 0.22, 0.28, 11, 0, 0.5), 0.3, true);
  furMarks(ctx, friend.shade, [[0.36, -0.2], [0.29, -0.13], [0.4, -0.08], [0.05, -0.06]]);
  ctx.translate(0.03, -0.32);
  ctx.rotate(0.2);
  drawHead(ctx, friend, 'none', 0, false);
  ctx.restore();
  ctx.save();
  ctx.translate(-0.4, 0);
  fur(ctx, coat.fur, [[-0.42, 0.03], [-0.44, -0.1], [-0.41, -0.24], [-0.34, -0.38], [-0.22, -0.48], [-0.08, -0.53], [0.06, -0.52], [0.18, -0.46], [0.27, -0.36], [0.33, -0.22], [0.36, -0.08], [0.36, 0.03]], 0.3, true);
  furMarks(ctx, coat.shade, [[-0.32, -0.24], [-0.24, -0.33], [-0.3, -0.1], [-0.18, -0.18], [-0.08, -0.1]], -0.02);
  ctx.translate(0.1, -0.4);
  ctx.rotate(-0.06);
  drawProfile(ctx, coat, hat, 0.6);
  ctx.restore();
  drawArm(ctx, coat, [-0.2, -0.16], [-0.04, -0.14], [0.05, -0.32], 0.105);
  drawArm(ctx, coat, [-0.26, -0.27], [-0.02, -0.3], [0.05, -0.62], 0.11);
}

/** Sits on a stone at the origin with its knees up. */
function drawSitter(ctx: Ctx, coat: Coat, hat: Hat, own: readonly number[]) {
  fur(ctx, coat.fur, oval(0, -0.33, 0.35, 0.4, 20, 0, 1, 0.18), 0.3);
  fur(ctx, coat.light, oval(0, -0.32, 0.18, 0.28, 13), 0.3);
  for (const s of [-1, 1]) {
    // Bent legs and long bare feet
    fur(ctx, coat.shade, oval(s * 0.25, -0.15, 0.17, 0.2, 13), 0.3);
    fur(ctx, coat.fur, oval(s * 0.255, -0.165, 0.15, 0.185, 13), 0.3);
    disc(ctx, coat.skin, s * 0.27, 0.025, 0.115, 0.042, s * 0.1);
    line(ctx, coat.shade, 0.012, () => {
      for (const d of [0.02, 0.06]) {
        ctx.moveTo(s * (0.3 + d), 0.005);
        ctx.lineTo(s * (0.32 + d), 0.045);
      }
    });
  }
  for (const s of [-1, 1]) drawArm(ctx, coat, [s * 0.29, -0.52], [s * 0.44, -0.36], [s * 0.27, -0.27], 0.115);
  ctx.save();
  ctx.translate(0, -0.58);
  ctx.rotate((own[2] - 0.5) * 0.26);
  drawHead(ctx, coat, hat, own[4] < 0.5 ? 0 : 0.6, false);
  ctx.restore();
}

/** Round boulder of radius 1 whose foot is on the origin. */
function drawStone(ctx: Ctx, stone: string, light: string, dark: string, snow: string, snowShade: string, capped: boolean, own: readonly number[]) {
  const [l, h, r] = [mix(0.95, 1.12, own[0]), mix(0.98, 1.2, own[1]), mix(0.95, 1.12, own[2])];
  const top = (own[3] - 0.5) * 0.4;
  const outline = () => {
    ctx.moveTo(-l, 0.08);
    ctx.bezierCurveTo(-l * 1.08, -h * 0.5, top - 0.55, -h, top, -h);
    ctx.bezierCurveTo(top + 0.6, -h, r * 1.1, -h * 0.5, r, 0.08);
    ctx.quadraticCurveTo(0, 0.24, -l, 0.08);
  };
  shape(ctx, stone, outline);
  ctx.save();
  ctx.beginPath();
  outline();
  ctx.clip();
  shape(ctx, dark, () => {
    ctx.moveTo(r * 1.2, -h);
    ctx.quadraticCurveTo(r * 0.72, -h * 0.35, -l * 0.25, 0.02);
    ctx.lineTo(-l * 0.25, 0.4);
    ctx.lineTo(r * 1.3, 0.4);
  });
  shape(ctx, light, () => {
    ctx.moveTo(-l * 0.86, -h * 0.28);
    ctx.quadraticCurveTo(-l * 0.72, -h * 0.72, -0.18, -h * 0.86);
    ctx.quadraticCurveTo(-l * 0.5, -h * 0.55, -l * 0.62, -h * 0.2);
  });
  ctx.restore();
  if (!capped) return;
  for (const [color, dy] of [[snowShade, 0.07], [snow, 0]] as const) {
    shape(ctx, color, () => {
      ctx.moveTo(-l * 0.97, -h * 0.42 + dy);
      ctx.bezierCurveTo(-l * 0.98, -h * 0.86, top - 0.5, -h * 1.17, top, -h * 1.17);
      ctx.bezierCurveTo(top + 0.52, -h * 1.17, r * 1.02, -h * 0.86, r * 0.98, -h * 0.45 + dy);
      for (let i = 4; i > 0; i--) {
        const x = mix(-l * 0.97, r * 0.98, (i - 1) / 4);
        ctx.quadraticCurveTo(x + 0.27, -h * (i % 2 ? 0.34 : 0.5) + dy * 1.6, x, -h * (i === 1 ? 0.42 : 0.66) + dy);
      }
    });
  }
}

/** Pine of height 1 with snow on every bough. */
function drawPine(ctx: Ctx, green: string, dark: string, trunk: string, snow: string, own: readonly number[]) {
  box(ctx, trunk, -0.026, -0.2, 0.052, 0.22);
  for (let i = 0; i < 5; i++) {
    const t = i / 4;
    const y = mix(-0.12, -0.76, t);
    const w = mix(0.33, 0.13, t) * mix(0.9, 1.1, own[i]);
    const h = mix(0.29, 0.24, t);
    poly(ctx, dark, [[0, y - h], [w, y + 0.012], [w * 0.52, y - 0.012], [w * 0.2, y + 0.035], [0, y]]);
    poly(ctx, green, [[0, y - h], [0, y + 0.02], [-w * 0.3, y + 0.035], [-w * 0.56, y - 0.008], [-w, y + 0.018]]);
    poly(ctx, green, [[0, y - h], [w * 0.24, y - h * 0.36], [w * 0.1, y - 0.01], [0, y + 0.02]]);
    shape(ctx, snow, () => {
      ctx.moveTo(0, y - h * 1.03);
      ctx.quadraticCurveTo(-w * 0.4, y - h * 0.62, -w * 0.96, y + 0.004);
      ctx.quadraticCurveTo(-w * 0.62, y - h * 0.24, -w * 0.42, y - h * 0.22);
      ctx.quadraticCurveTo(-w * 0.26, y - h * 0.52, 0, y - h * 0.5);
      ctx.quadraticCurveTo(w * 0.16, y - h * 0.4, w * 0.34, y - h * 0.24);
      ctx.quadraticCurveTo(w * 0.24, y - h * 0.62, 0, y - h * 1.03);
    });
  }
}

/** Stone lantern of height 1 with a lit window. */
function drawLantern(ctx: Ctx, stone: string, dark: string, glow: string, snow: string) {
  poly(ctx, stone, [[-0.2, 0], [-0.15, -0.08], [0.15, -0.08], [0.2, 0]]);
  box(ctx, stone, -0.075, -0.4, 0.15, 0.33);
  box(ctx, dark, 0.02, -0.4, 0.055, 0.33);
  poly(ctx, stone, [[-0.21, -0.47], [0.21, -0.47], [0.13, -0.38], [-0.13, -0.38]]);
  box(ctx, dark, -0.145, -0.68, 0.29, 0.21);
  box(ctx, glow, -0.085, -0.65, 0.17, 0.15, 0.02);
  shape(ctx, stone, () => {
    ctx.moveTo(-0.32, -0.67);
    ctx.quadraticCurveTo(-0.12, -0.74, -0.06, -0.86);
    ctx.lineTo(0.06, -0.86);
    ctx.quadraticCurveTo(0.12, -0.74, 0.32, -0.67);
  });
  shape(ctx, snow, () => {
    ctx.moveTo(-0.33, -0.69);
    ctx.quadraticCurveTo(-0.15, -0.9, -0.06, -0.92);
    ctx.quadraticCurveTo(0, -1.02, 0.06, -0.92);
    ctx.quadraticCurveTo(0.15, -0.9, 0.33, -0.69);
    ctx.quadraticCurveTo(0.16, -0.8, 0, -0.77);
    ctx.quadraticCurveTo(-0.16, -0.8, -0.33, -0.69);
  });
}

type Item = 'soak' | 'towel' | 'snowy' | 'mother' | 'wader' | 'groom' | 'stone' | 'sitter';
const ORDER: readonly Item[] = ['soak', 'stone', 'wader', 'towel', 'groom', 'sitter', 'snowy', 'mother', 'stone'];
const ROOM: Record<Item, number> = { soak: 1.08, towel: 1.08, snowy: 1.08, mother: 1.18, wader: 1.5, groom: 1.7, stone: 1, sitter: 1.12 };

// scheme-mode: semantic — a dark bg makes it night, a light one day; faces take the reddest foreground, water the bluest
export const snowMonkeyHotSpring: PatternGenerator = {
  name: 'snow-monkey-hot-spring',
  displayName: 'Snow Monkey Hot Spring',
  description:
    'Snow monkeys with red faces and thick fur soak in a steaming hot spring between round snowy rocks, with snow or a towel on their heads, one grooming a friend and babies on their mothers’ backs. Japanese winter, onsen, relaxing.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const monkeySize = getParam(options, paramDefs, 'monkeySize');
    const steam = getParam(options, paramDefs, 'steam');
    const snowfall = getParam(options, paramDefs, 'snowfall');
    const granularity = getParam(options, paramDefs, 'granularity');
    const { width, height } = enterVisibleFrame(ctx, options);
    const short = Math.min(width, height);
    const fine = granularity ** 0.6;
    const unit = short / fine;
    const place = forkPlaces(rand);
    const scene = rolls(place(0), 6);

    // ── Colours ──
    const byLight = [bg, ...fgColors].sort((p, q) => contrastRatio(q, '#000000') - contrastRatio(p, '#000000'));
    const [pale, darkest] = [byLight[0], byLight[byLight.length - 1]];
    const ink = contrastRatio(darkest, '#000000') > 2.4 ? lerpColor(darkest, '#000000', 0.45) : darkest;
    const found = withoutColor(withoutColor(byLight, darkest), pale);
    const colors = found.some((color) => color !== pale) ? found : [0.3, 0.46, 0.62].map((t) => lerpColor(ink, pale, t));
    const night = contrastRatio(bg, '#ffffff') > contrastRatio(bg, '#000000');
    const cool = nearestHue(colors, 205);
    const red = nearestHue(colors, 6);
    const tan = nearestHue(colors, 36);
    const green = nearestHue(colors, 140);
    const snow = lerpColor(pale, '#ffffff', night ? 0.1 : 0.5);
    const snowShade = lerpColor(pale, cool, night ? 0.4 : 0.32);
    const skyTop = night ? lerpColor(ink, cool, 0.3) : lerpColor(cool, pale, 0.42);
    const skyLow = night ? lerpColor(ink, cool, 0.55) : lerpColor(cool, pale, 0.72);
    const waterFar = night ? lerpColor(cool, ink, 0.32) : lerpColor(cool, pale, 0.34);
    const waterNear = night ? lerpColor(cool, ink, 0.58) : lerpColor(cool, ink, 0.24);
    const furTones = [
      lerpColor(lerpColor(tan, pale, 0.36), ink, 0.28),
      lerpColor(lerpColor(tan, pale, 0.5), ink, 0.16),
      lerpColor(lerpColor(tan, ink, 0.36), pale, 0.18),
    ].map((tone) => contrastingColor(lerpColor(waterFar, waterNear, 0.5), [tone, lerpColor(tone, pale, 0.4), lerpColor(tone, pale, 0.7), pale], 1.5));
    const coatOf = (roll: number, towelRoll: number): Coat => {
      const tone = pick(furTones, roll);
      const light = lerpColor(tone, pale, 0.42);
      const skin = contrastingColor(light, [lerpColor(red, pale, 0.12), lerpColor(red, ink, 0.3), ink], 1.45);
      const stripe = contrastingColor(snow, [pick(colors, towelRoll), cool, ink], 1.7);
      return {
        fur: tone,
        light,
        shade: lerpColor(tone, ink, 0.4),
        skin,
        blush: lerpColor(skin, pale, 0.24),
        ink: contrastingColor(skin, [ink, pale], 2.2),
        snow,
        snowShade,
        towel: snow,
        stripe,
      };
    };
    const stone = lerpColor(lerpColor(ink, cool, 0.34), pale, night ? 0.22 : 0.26);
    const stoneLight = lerpColor(stone, pale, 0.26);
    const stoneDark = lerpColor(stone, ink, 0.42);

    // ── Sky, hills and the snowy bank with pines ──
    const shore = height * 0.31;
    const air = ctx.createLinearGradient(0, 0, 0, shore);
    air.addColorStop(0, skyTop);
    air.addColorStop(1, skyLow);
    ctx.fillStyle = air;
    ctx.fillRect(-1, -1, width + 2, height + 2);
    const orb = lerpColor(pale, tan, 0.25);
    const orbX = width * mix(0.2, 0.8, scene[0]);
    disc(ctx, withAlpha(orb, 0.3), orbX, shore * 0.36, unit * 0.075);
    disc(ctx, orb, orbX, shore * 0.36, unit * 0.055);
    for (const layer of [0, 1]) {
      const step = unit * (0.62 - layer * 0.12);
      const hill = lerpColor(lerpColor(cool, ink, 0.2 + layer * 0.12), skyLow, night ? 0.45 : 0.55 - layer * 0.2);
      for (let i = -1; i < width / step + 1; i++) {
        const own = rolls(place(1, layer, i), 4);
        const [x, top] = [(i + own[0]) * step, shore * mix(0.18, 0.5, own[1]) + layer * shore * 0.14];
        const w = step * mix(0.75, 1.05, own[2]);
        poly(ctx, hill, [[x - w, shore * 1.05], [x, top], [x + w, shore * 1.05]]);
        const drop = (shore - top) * 0.42;
        const slope = w / (shore * 1.05 - top);
        poly(ctx, lerpColor(snow, hill, 0.12), [[x, top], [x + drop * slope, top + drop], [x + drop * slope * 0.45, top + drop * 0.72], [x + drop * slope * 0.1, top + drop * 1.06], [x - drop * slope * 0.35, top + drop * 0.7], [x - drop * slope * 0.8, top + drop * 0.8]]);
      }
    }
    const treeGreen = contrastingColor(skyLow, [lerpColor(green, ink, 0.35), lerpColor(green, ink, 0.65)], 1.5);
    const treeStep = unit * 0.12;
    for (let i = -1; i < width / treeStep + 1; i++) {
      const own = rolls(place(2, i), 9);
      const back = own[5] < 0.5;
      if (own[6] < 0.12) continue;
      const s = unit * mix(0.19, 0.31, own[7]) * (back ? 0.8 : 1);
      const tone = back ? lerpColor(treeGreen, skyLow, 0.3) : treeGreen;
      ctx.save();
      ctx.translate((i + own[8]) * treeStep, shore * (back ? 0.93 : 0.98));
      ctx.scale(s, s);
      drawPine(ctx, tone, lerpColor(tone, ink, 0.35), lerpColor(tan, ink, 0.65), back ? lerpColor(snow, skyLow, 0.25) : snow, own);
      ctx.restore();
    }
    const mound = unit * 0.34;
    for (const layer of [0, 1]) {
      for (let i = -1; i < width / mound + 1; i++) {
        const own = rolls(place(3, layer, i), 3);
        disc(ctx, layer ? snow : snowShade, (i + own[0]) * mound, shore * 1.13 + layer * unit * 0.028, mound * mix(0.7, 0.95, own[1]), unit * mix(0.075, 0.12, own[2]));
      }
    }
    const lanternStep = unit * 0.92;
    for (let i = 0; i < Math.ceil(width / lanternStep); i++) {
      const own = rolls(place(4, i), 3);
      const s = unit * 0.2;
      const [x, y] = [(i + mix(0.15, 0.85, own[0])) * lanternStep, shore * 1.02 + unit * 0.02];
      const glow = lerpColor(tan, pale, 0.35);
      disc(ctx, withAlpha(glow, night ? 0.24 : 0.16), x, y - s * 0.58, s * 0.5);
      ctx.save();
      ctx.translate(x, y);
      ctx.scale(s, s);
      drawLantern(ctx, stone, stoneDark, glow, snow);
      ctx.restore();
    }

    // ── The pool ──
    const rim = shore + unit * 0.05;
    const water = ctx.createLinearGradient(0, rim, 0, height);
    water.addColorStop(0, waterFar);
    water.addColorStop(1, waterNear);
    ctx.fillStyle = water;
    ctx.fillRect(-1, rim, width + 2, height - rim + 2);
    const waterAt = (y: number) => lerpColor(waterFar, waterNear, clamp01((y - rim) / (height - rim)));
    const lens = (x: number, y: number, half: number, thick: number, color: string) =>
      shape(ctx, color, () => {
        ctx.moveTo(x - half, y);
        ctx.quadraticCurveTo(x, y - thick, x + half, y);
        ctx.quadraticCurveTo(x, y + thick, x - half, y);
      });
    const glints = Math.round((16 * width * fine * fine) / short);
    for (let i = 0; i < glints; i++) {
      const own = rolls(place(5, i), 4);
      const v = own[1] ** 0.8;
      const y = mix(rim, height, v);
      const half = unit * mix(0.02, 0.07, own[2]) * mix(0.6, 1.3, v);
      lens(own[0] * width, y, half, half * 0.13, lerpColor(waterAt(y), own[3] < 0.6 ? pale : ink, own[3] < 0.6 ? 0.4 : 0.22));
    }
    const drawRock = (x: number, y: number, r: number, own: readonly number[], capped: boolean, wet: boolean) => {
      ctx.save();
      ctx.translate(x, y);
      if (wet) {
        disc(ctx, withAlpha(ink, 0.22), 0, r * 0.16, r * 1.22, r * 0.2);
        line(ctx, withAlpha(pale, 0.55), Math.max(0.9, r * 0.03), () => ctx.ellipse(0, r * 0.12, r * 1.24, r * 0.21, 0, 0.35, Math.PI - 0.25));
      }
      ctx.scale(r, r * 0.8);
      drawStone(ctx, stone, stoneLight, stoneDark, snow, snowShade, capped, own);
      ctx.restore();
    };
    const rimStep = unit * 0.105;
    for (let i = -1; i < width / rimStep + 1; i++) {
      const own = rolls(place(6, i), 7);
      drawRock((i + own[4]) * rimStep, rim + unit * mix(0.0, 0.022, own[5]), unit * mix(0.045, 0.078, own[6]), own, own[3] < 0.8, true);
    }

    // ── Rows of bathers from the far side to the near side ──
    const rows = Math.max(2, Math.min(14, Math.round((3 * fine * (height / short)) / monkeySize ** 0.8)));
    const flakeSize = unit * 0.008;
    const steamColor = lerpColor(snow, cool, night ? 0.12 : 0.04);
    /** A low cloud with a flat foot and wisps that curl up from it. */
    const drawSteam = (x: number, y: number, s: number, own: readonly number[], alpha: number) => {
      ctx.fillStyle = withAlpha(steamColor, alpha);
      // One path, so that overlapping puffs do not add up
      ctx.beginPath();
      const puffs = 7;
      for (let k = 0; k < puffs; k++) {
        const u = (k / (puffs - 1)) * 2 - 1;
        const r = s * mix(0.13, 0.27, own[k]) * (1 - 0.55 * u * u);
        const [px, py] = [x + u * s * 0.72, y - r * 0.72];
        ctx.moveTo(px + r, py);
        ctx.arc(px, py, r, 0, TAU);
      }
      for (const [dy, w, k] of [[-0.02, 2.0, 7], [0.075, 1.4, 8]] as const) ctx.roundRect(x + (own[k] - 0.5) * s * 0.5 - (w * s) / 2, y + dy * s, w * s, s * 0.11, s * 0.055);
      ctx.fill();
      for (const side of [-1, 1]) {
        const [x0, y0] = [x + side * s * mix(0.1, 0.42, own[8]), y - s * mix(0.42, 0.5, own[3])];
        const tall = s * mix(0.45, 0.85, own[side < 0 ? 9 : 5]);
        const sway = s * 0.2 * side;
        // Ribbon that is wide in the middle and thin at both ends
        shape(ctx, withAlpha(steamColor, alpha * 0.8), () => {
          ctx.moveTo(x0, y0);
          ctx.bezierCurveTo(x0 + sway, y0 - tall * 0.3, x0 - sway, y0 - tall * 0.62, x0 + s * 0.05, y0 - tall);
          ctx.bezierCurveTo(x0 - sway + s * 0.12, y0 - tall * 0.58, x0 + sway + s * 0.12, y0 - tall * 0.3, x0, y0);
        });
      }
    };

    for (let row = 0; row < rows; row++) {
      const v = rows === 1 ? 1 : row / (rows - 1);
      const base = mix(rim + (height - rim) * (0.31 / Math.max(1, rows / 3)), height * 0.93, v ** 1.08);
      const size = unit * mix(0.2, 0.31, v) * monkeySize * (rows > 5 ? 1.04 : 1);
      const lead = rolls(place(7, row), 3);
      let x = -size * mix(0.2, 1.2, lead[0]);
      const offset = Math.floor(lead[1] * ORDER.length);
      for (let i = 0; i < 90; i++) {
        const item = ORDER[(offset + i * (lead[2] < 0.5 ? 1 : 4)) % ORDER.length];
        const own = rolls(place(8, row, i), 12);
        const room = ROOM[item] * size * mix(1.02, 1.24, own[0]);
        const cx = x + room / 2;
        x += room;
        if (cx - room > width) continue;
        const y = base + (own[1] - 0.5) * size * 0.3;
        const coat = coatOf(own[5], own[6]);
        const child = coatOf((own[5] + 0.34) % 1, own[6]);
        const flip = own[7] < 0.5 ? -1 : 1;
        if (item === 'stone') {
          drawRock(cx, y, size * 0.44, own, true, true);
          drawRock(cx + size * 0.36 * flip, y + size * 0.1, size * 0.22, own.slice(2), own[8] < 0.6, true);
          continue;
        }
        if (item === 'sitter') {
          drawRock(cx, y, size * 0.52, own, false, true);
          ctx.save();
          ctx.translate(cx, y - size * 0.36);
          ctx.scale(size * 0.92 * flip, size * 0.92);
          drawSitter(ctx, coat, own[8] < 0.5 ? 'snow' : 'none', own);
          ctx.restore();
          continue;
        }
        const half = size * (item === 'wader' ? 0.6 : item === 'groom' ? 0.78 : 0.5);
        const middle = item === 'wader' ? -0.07 * flip * size : 0;
        // Dark reflection and rings around the wet fur
        disc(ctx, withAlpha(lerpColor(coat.fur, ink, 0.55), 0.38), cx + middle, y + size * 0.075, half * 1.02, size * 0.105);
        ctx.save();
        ctx.translate(cx, y);
        ctx.scale(size * flip, size);
        if (item === 'wader') drawWader(ctx, coat, child, own[8] < 0.5 ? 'snow' : 'none');
        else if (item === 'groom') drawGrooming(ctx, coat, child, own[8] < 0.4 ? 'towel' : 'none');
        else drawSoaker(ctx, coat, item === 'towel' ? 'towel' : item === 'snowy' ? 'snow' : 'none', own, item === 'mother' ? child : undefined);
        ctx.restore();
        for (let k = 0; k < 3; k++) {
          const from = own[k + 2] * 0.5;
          line(ctx, withAlpha(pale, 0.72 - k * 0.2), Math.max(0.9, size * (0.017 - k * 0.003)), () =>
            ctx.ellipse(cx + middle, y + size * 0.025, half * (1.06 + k * 0.17), size * (0.105 + k * 0.042), 0, from * 0.5 + 0.05, Math.PI - from * 0.4 - 0.05),
          );
        }
        // Yuzu fruits float between the bathers.
        if (own[9] < 0.42) {
          const fruit = size * 0.062;
          for (let k = 0; k < 2 + Math.floor(own[10] * 2); k++) {
            const [fx, fy] = [cx + (own[k + 1] - 0.5) * size * 1.3, y + size * (0.23 + k * 0.05)];
            disc(ctx, withAlpha(ink, 0.25), fx, fy + fruit * 0.55, fruit * 1.25, fruit * 0.4);
            disc(ctx, contrastingColor(waterAt(fy), [nearestHue(colors, 46), pale], 1.4), fx, fy, fruit, fruit * 0.92);
            disc(ctx, lerpColor(green, ink, 0.3), fx + fruit * 0.3, fy - fruit * 0.85, fruit * 0.5, fruit * 0.22, -0.4);
          }
        }
      }
      // Steam drifts between this row and the next.
      const plumes = Math.ceil(width / (size * 1.35));
      for (let i = 0; i < plumes; i++) {
        const own = rolls(place(9, row, i), 12);
        if (own[10] > steam * 0.72) continue;
        drawSteam((i + own[11]) * size * 1.35, base + size * mix(0.02, 0.36, own[0]), size * mix(0.62, 1.0, own[1]) * mix(0.8, 1.2, steam), own.slice(1), mix(0.3, 0.72, steam));
      }
    }

    // ── Falling snow ──
    const flakes = Math.round(((150 * width * height * fine ** 1.2) / (short * short)) * snowfall);
    ctx.fillStyle = snow;
    for (let i = 0; i < flakes; i++) {
      const own = rolls(place(10, i), 3);
      const r = Math.max(0.9, flakeSize * mix(0.45, 1.2, own[2] ** 2) * mix(0.75, 1.15, snowfall));
      ctx.beginPath();
      ctx.arc(own[0] * width, own[1] * height, r, 0, TAU);
      ctx.fill();
    }
    ctx.restore();
  },
};
