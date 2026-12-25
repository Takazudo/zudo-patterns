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
  forkRand,
  hasWarmth,
  nearestHue,
  tossLayout,
  withoutColor,
  type Rand,
} from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'blanketSize', label: 'Blanket Size', min: 0.75, max: 1.4, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'foodMix', label: 'Food (snack to feast)', min: 0.3, max: 1, step: 0.05, defaultValue: 0.75 },
  { type: 'slider', key: 'folds', label: 'Folds and Wrinkles', min: 0.1, max: 1, step: 0.05, defaultValue: 0.6 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];

const pick = <T,>(items: readonly T[], roll: number): T => items[Math.min(items.length - 1, Math.floor(roll * items.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const range = (from: number, to: number, steps: number) => Array.from({ length: steps + 1 }, (_, i) => mix(from, to, i / steps));

interface Colors {
  gap: string;
  grass: string;
  blade: string;
  shade: string;
  light: string;
  ink: string;
  brights: string[];
  red: string;
  green: string;
  crust: string;
  crumb: string;
  jam: string;
  sun: string;
  plate: string;
  rim: string;
  wicker: string;
  skins: string[];
}

// ── Drawing helpers ─────────────────────────────────────────────────────────

function fillPoly(ctx: Ctx, color: string, points: readonly Dot[]) {
  ctx.beginPath();
  points.forEach(([x, y]) => ctx.lineTo(x, y));
  ctx.closePath();
  ctx.fillStyle = color;
  ctx.fill();
}

function line(ctx: Ctx, color: string, width: number, points: readonly Dot[]) {
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.beginPath();
  points.forEach(([x, y]) => ctx.lineTo(x, y));
  ctx.stroke();
}

function disc(ctx: Ctx, color: string, x: number, y: number, rx: number, ry = rx, turn = 0) {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.ellipse(x, y, rx, ry, turn, 0, TAU);
  ctx.fill();
}

function ring(ctx: Ctx, color: string, width: number, x: number, y: number, r: number) {
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.beginPath();
  ctx.arc(x, y, r, 0, TAU);
  ctx.stroke();
}

function at(ctx: Ctx, x: number, y: number, turn: number, size: number, draw: () => void) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(turn);
  ctx.scale(size, size);
  draw();
  ctx.restore();
}

/** A shape with its shadow below it and a gap line around it. */
function piece(ctx: Ctx, color: string, colors: Colors, trace: () => void, gap = 0.1, drop = 0.09) {
  if (drop > 0) {
    ctx.save();
    ctx.translate(drop, drop);
    ctx.beginPath();
    trace();
    ctx.fillStyle = withAlpha(colors.ink, 0.3);
    ctx.fill();
    ctx.restore();
  }
  ctx.beginPath();
  trace();
  if (gap > 0) {
    ctx.strokeStyle = colors.gap;
    ctx.lineWidth = gap;
    ctx.stroke();
  }
  ctx.fillStyle = color;
  ctx.fill();
}

/** Draw with teeth marks cut out: three round nips side by side around (x, y). */
function bitten(ctx: Ctx, x: number, y: number, r: number, along: number, draw: () => void) {
  ctx.save();
  for (const k of [-1, 0, 1]) {
    ctx.beginPath();
    ctx.rect(-4, -4, 8, 8);
    ctx.arc(x + Math.cos(along) * k * r * 1.1, y + Math.sin(along) * k * r * 1.1, k === 0 ? r * 1.15 : r, 0, TAU);
    ctx.clip('evenodd');
  }
  draw();
  ctx.restore();
}

// ── Food, seen from above, inside a circle of radius 1 ──────────────────────

type Food = (ctx: Ctx, rand: Rand, colors: Colors) => void;

function drawPlate(ctx: Ctx, rand: Rand, colors: Colors, r = 1) {
  const [kind, tone] = rolls(rand, 2);
  const band = pick(colors.brights, tone);
  piece(ctx, colors.plate, colors, () => ctx.arc(0, 0, r, 0, TAU), 0.05, 0.1);
  if (kind < 0.6) ring(ctx, band, 0.06, 0, 0, r * 0.88);
  else
    for (let i = 0; i < 18; i++) disc(ctx, band, Math.cos((i / 18) * TAU) * r * 0.87, Math.sin((i / 18) * TAU) * r * 0.87, 0.05);
  ring(ctx, colors.rim, 0.045, 0, 0, r * 0.7);
}

const strawberry: Food = (ctx, rand, colors) => {
  rand();
  piece(ctx, colors.red, colors, () => {
    ctx.moveTo(0, 0.95);
    ctx.bezierCurveTo(-0.6, 0.6, -1.0, -0.1, -0.7, -0.5);
    ctx.bezierCurveTo(-0.45, -0.75, 0.45, -0.75, 0.7, -0.5);
    ctx.bezierCurveTo(1.0, -0.1, 0.6, 0.6, 0, 0.95);
  }, 0.16, 0.14);
  for (const [x, y] of [[-0.4, -0.1], [0, -0.05], [0.4, -0.1], [-0.2, 0.25], [0.2, 0.25], [0, 0.55]]) disc(ctx, contrastingColor(colors.red, [colors.crumb, colors.light, colors.ink], 1.4), x, y, 0.06, 0.09);
  ctx.fillStyle = colors.green;
  ctx.beginPath();
  for (let i = 0; i < 10; i++) {
    const angle = (i / 10) * TAU;
    const r = i % 2 ? 0.16 : 0.52;
    ctx.lineTo(Math.cos(angle) * r, -0.55 + Math.sin(angle) * r * 0.55);
  }
  ctx.fill();
};

const sandwich: Food = (ctx, rand, colors) => {
  const [bite, second] = rolls(rand, 2);
  drawPlate(ctx, forkRand(rand), colors);
  const half = (chewed: boolean) => {
    const draw = () => {
      // Lettuce, tomato and cheese look out of the cut side.
      ctx.fillStyle = colors.green;
      ctx.beginPath();
      ctx.moveTo(-0.6, 0.12);
      for (let i = 0; i < 7; i++) ctx.quadraticCurveTo(-0.6 + (i + 0.5) * 0.171, i % 2 ? 0.3 : 0.4, -0.6 + (i + 1) * 0.171, 0.16);
      ctx.lineTo(0, 0);
      ctx.fill();
      for (const x of [-0.32, 0.05, 0.36]) disc(ctx, colors.red, x, 0.13, 0.17, 0.12);
      fillPoly(ctx, colors.sun, [[-0.5, 0.05], [0.5, 0.05], [0.4, 0.2], [0.18, 0.12], [-0.06, 0.21], [-0.3, 0.12]]);
      ctx.lineJoin = 'round';
      ctx.beginPath();
      ctx.moveTo(-0.56, 0.06);
      ctx.lineTo(0, -0.5);
      ctx.lineTo(0.56, 0.06);
      ctx.closePath();
      ctx.strokeStyle = colors.crust;
      ctx.lineWidth = 0.16;
      ctx.stroke();
      ctx.fillStyle = colors.crumb;
      ctx.fill();
      for (const [x, y] of [[-0.2, -0.05], [0.12, -0.18], [0.24, -0.02], [-0.02, -0.28]]) disc(ctx, lerpColor(colors.crumb, colors.crust, 0.45), x, y, 0.035, 0.025);
    };
    if (chewed) bitten(ctx, -0.02, -0.5, 0.13, 0.1, draw);
    else draw();
  };
  at(ctx, -0.02, -0.12, 0.12, 0.92, () => half(bite < 0.6));
  if (second < 0.72) at(ctx, 0.04, 0.16, Math.PI + 0.1, 0.92, () => half(false));
  else for (const [x, y, r] of [[-0.2, 0.42, 0.06], [0.1, 0.5, 0.04], [0.28, 0.36, 0.05]]) disc(ctx, colors.crust, x, y, r);
};

const melonSlice: Food = (ctx, rand, colors) => {
  const [bite, spread] = rolls(rand, 2);
  const wedge = () => {
    piece(ctx, colors.green, colors, () => {
      ctx.moveTo(-1, -0.42);
      ctx.arc(0, -0.42, 1, Math.PI, 0, true);
      ctx.closePath();
    }, 0.1);
    ctx.fillStyle = colors.crumb;
    ctx.beginPath();
    ctx.arc(0, -0.42, 0.87, Math.PI, 0, true);
    ctx.fill();
    ctx.fillStyle = colors.red;
    ctx.beginPath();
    ctx.arc(0, -0.42, 0.76, Math.PI, 0, true);
    ctx.fill();
    ctx.fillStyle = contrastingColor(colors.red, [colors.ink, colors.light], 2);
    ctx.beginPath();
    for (const [r, n] of [[0.56, 6], [0.3, 3]]) {
      for (let i = 0; i < n; i++) {
        const angle = ((i + 0.6) / (n + 0.2)) * Math.PI;
        ctx.ellipse(Math.cos(angle) * r, -0.42 + Math.sin(angle) * r, 0.06, 0.035, angle, 0, TAU);
        ctx.closePath();
      }
    }
    ctx.fill();
  };
  if (bite < 0.65) bitten(ctx, (spread - 0.5) * 0.7, -0.44, 0.15, 0, wedge);
  else wedge();
};

const melonHalf: Food = (ctx, rand, colors) => {
  const [turn] = rolls(rand, 1);
  piece(ctx, colors.green, colors, () => ctx.ellipse(0, 0, 1, 0.92, 0, 0, TAU), 0.06, 0.12);
  disc(ctx, colors.crumb, 0, 0, 0.9, 0.82);
  disc(ctx, colors.red, 0, 0, 0.82, 0.74);
  const seed = contrastingColor(colors.red, [colors.ink, colors.light], 2);
  for (const [r, n] of [[0.6, 13], [0.36, 7]]) {
    for (let i = 0; i < n; i++) {
      const angle = turn * TAU + (i / n) * TAU;
      disc(ctx, seed, Math.cos(angle) * r, Math.sin(angle) * r * 0.9, 0.055, 0.03, angle);
    }
  }
  disc(ctx, withAlpha(colors.light, 0.3), -0.05, -0.02, 0.12, 0.1);
};

const cake: Food = (ctx, rand, colors) => {
  const [icing, second, open, berries] = rolls(rand, 4);
  drawPlate(ctx, forkRand(rand), colors);
  const cream = contrastingColor(colors.plate, [pick(colors.brights, icing)], 1.2);
  const top = contrastingColor(cream, [lerpColor(cream, colors.light, 0.72), colors.light, colors.ink], 1.25);
  const from = open * TAU;
  const to = from + TAU - 0.86;
  const wedge = (r: number) => {
    ctx.moveTo(0, 0);
    ctx.arc(0, 0, r, from, to);
    ctx.closePath();
  };
  piece(ctx, cream, colors, () => wedge(0.74), 0.06, 0.07);
  // Icing runs over the edge in waves.
  ctx.fillStyle = top;
  ctx.beginPath();
  ctx.moveTo(0, 0);
  for (let i = 0; i <= 60; i++) {
    const angle = mix(from, to, i / 60);
    const r = 0.61 + 0.06 * Math.sin((i / 60) * 52);
    ctx.lineTo(Math.cos(angle) * r, Math.sin(angle) * r);
  }
  ctx.closePath();
  ctx.fill();
  const count = berries < 0.5 ? 7 : 9;
  const berry = second < 0.6 ? colors.red : contrastingColor(top, [pick(colors.brights, second), colors.ink], 1.5);
  for (let i = 0; i < count; i++) {
    const angle = mix(from + 0.24, to - 0.24, i / (count - 1));
    disc(ctx, colors.light, Math.cos(angle) * 0.44, Math.sin(angle) * 0.44, 0.125);
    disc(ctx, berry, Math.cos(angle) * 0.44, Math.sin(angle) * 0.44, 0.095);
    disc(ctx, withAlpha(colors.light, 0.75), Math.cos(angle) * 0.44 - 0.03, Math.sin(angle) * 0.44 - 0.03, 0.028);
  }
  for (let i = 0; i < 9; i++) {
    const angle = mix(from + 0.3, to - 0.3, i / 8);
    disc(ctx, cream, Math.cos(angle) * 0.22, Math.sin(angle) * 0.22, 0.03);
  }
  const middle = to + 0.43;
  for (const [r, spread, size] of [[0.3, 0.2, 0.035], [0.46, -0.25, 0.045], [0.56, 0.2, 0.03]]) disc(ctx, cream, Math.cos(middle + spread) * r, Math.sin(middle + spread) * r, size);
};

const pie: Food = (ctx, rand, colors) => {
  const [fill, turn] = rolls(rand, 2);
  const filling = contrastingColor(colors.crust, [fill < 0.5 ? colors.red : colors.jam, colors.ink], 1.5);
  piece(ctx, contrastingColor(colors.crust, [colors.plate, colors.ink], 1.3), colors, () => ctx.arc(0, 0, 0.98, 0, TAU), 0.05, 0.12);
  ctx.fillStyle = colors.crust;
  ctx.beginPath();
  for (let i = 0; i < 22; i++) {
    const angle = (i / 22) * TAU;
    ctx.moveTo(Math.cos(angle) * 0.78, Math.sin(angle) * 0.78);
    ctx.arc(Math.cos(angle) * 0.78, Math.sin(angle) * 0.78, 0.135, 0, TAU);
  }
  ctx.fill();
  disc(ctx, filling, 0, 0, 0.72);
  ctx.save();
  ctx.beginPath();
  ctx.arc(0, 0, 0.74, 0, TAU);
  ctx.clip();
  ctx.rotate(turn);
  for (const angle of [0, Math.PI / 2]) {
    ctx.save();
    ctx.rotate(angle);
    for (const x of [-0.48, -0.16, 0.16, 0.48]) {
      ctx.fillStyle = lerpColor(colors.crust, colors.ink, 0.28);
      ctx.fillRect(x - 0.055, -1, 0.15, 2);
      ctx.fillStyle = colors.crust;
      ctx.fillRect(x - 0.075, -1, 0.14, 2);
    }
    ctx.restore();
  }
  ctx.restore();
};

const cup: Food = (ctx, rand, colors) => {
  const [tone, turn, tea] = rolls(rand, 3);
  const color = pick(colors.brights, tone);
  piece(ctx, colors.plate, colors, () => ctx.arc(0, 0, 0.95, 0, TAU), 0.07, 0.12);
  ring(ctx, color, 0.07, 0, 0, 0.8);
  ctx.save();
  ctx.rotate(turn * TAU);
  line(ctx, color, 0.17, [[0.4, -0.1], [0.78, -0.12], [0.78, 0.12], [0.4, 0.1]]);
  disc(ctx, color, 0, 0, 0.56);
  disc(ctx, contrastingColor(color, [colors.plate, colors.ink], 1.3), 0, 0, 0.46);
  disc(ctx, tea < 0.5 ? lerpColor(colors.crust, colors.ink, 0.45) : lerpColor(colors.sun, colors.crust, 0.4), 0, 0, 0.4);
  ctx.strokeStyle = withAlpha(colors.light, 0.75);
  ctx.lineWidth = 0.05;
  ctx.beginPath();
  ctx.arc(0, 0, 0.29, 2.6, 4);
  ctx.stroke();
  ctx.restore();
};

const lemonade: Food = (ctx, rand, colors) => {
  const [turn, tone] = rolls(rand, 2);
  const glass = pick(colors.brights, tone);
  ctx.rotate(turn * TAU);
  ctx.lineJoin = 'round';
  line(ctx, colors.gap, 0.3, [[0.5, -0.25], [1, -0.2], [1, 0.2], [0.5, 0.25]]);
  line(ctx, glass, 0.18, [[0.5, -0.25], [1, -0.2], [1, 0.2], [0.5, 0.25]]);
  piece(ctx, glass, colors, () => {
    ctx.moveTo(-0.98, 0);
    ctx.quadraticCurveTo(-0.72, -0.18, -0.62, -0.4);
    ctx.arc(0, 0, 0.74, Math.PI * 1.18, Math.PI * 0.82);
    ctx.quadraticCurveTo(-0.72, 0.18, -0.98, 0);
  }, 0.07, 0.12);
  disc(ctx, lerpColor(colors.sun, colors.light, 0.5), 0, 0, 0.62);
  for (const [x, y, r] of [[-0.18, -0.2, 0.27], [0.24, 0.16, 0.25], [-0.2, 0.32, 0.2]]) {
    disc(ctx, colors.sun, x, y, r);
    disc(ctx, colors.light, x, y, r * 0.84);
    for (let i = 0; i < 7; i++) {
      const angle = (i / 7) * TAU + x * 5;
      fillPoly(ctx, colors.sun, [[x + Math.cos(angle) * r * 0.12, y + Math.sin(angle) * r * 0.12], [x + Math.cos(angle - 0.32) * r * 0.72, y + Math.sin(angle - 0.32) * r * 0.72], [x + Math.cos(angle + 0.32) * r * 0.72, y + Math.sin(angle + 0.32) * r * 0.72]]);
    }
  }
  for (const [x, y, a] of [[0.3, -0.24, 0.4], [0.02, 0.06, 1]]) at(ctx, x, y, a, 0.2, () => { ctx.fillStyle = withAlpha(colors.light, 0.85); ctx.beginPath(); ctx.roundRect(-0.6, -0.6, 1.2, 1.2, 0.3); ctx.fill(); });
};

const cheese: Food = (ctx, rand, colors) => {
  const [turn] = rolls(rand, 1);
  piece(ctx, colors.wicker, colors, () => {
    ctx.roundRect(-0.86, -0.56, 1.5, 1.12, 0.2);
    ctx.roundRect(0.6, -0.15, 0.38, 0.3, 0.14);
  }, 0.07, 0.1);
  for (const y of [-0.34, -0.1, 0.2, 0.4]) line(ctx, lerpColor(colors.wicker, colors.ink, 0.2), 0.025, [[-0.78, y], [0.55, y + 0.03]]);
  disc(ctx, colors.gap, 0.86, 0, 0.05);
  at(ctx, -0.28, 0, (turn - 0.5) * 0.5, 1, () => {
    piece(ctx, colors.sun, colors, () => {
      ctx.moveTo(0.46, 0.0);
      ctx.lineTo(-0.36, -0.38);
      ctx.quadraticCurveTo(-0.5, 0, -0.36, 0.38);
      ctx.closePath();
    }, 0.05, 0.05);
    const hole = lerpColor(colors.sun, colors.ink, 0.3);
    for (const [x, y, r] of [[-0.22, -0.12, 0.08], [-0.12, 0.14, 0.06], [0.12, 0, 0.06], [-0.32, 0.12, 0.045]]) disc(ctx, hole, x, y, r);
  });
  at(ctx, 0.36, 0.06, 1.35, 1, () => {
    line(ctx, lerpColor(colors.light, colors.ink, 0.2), 0.1, [[-0.4, 0], [0.02, 0]]);
    line(ctx, contrastingColor(colors.wicker, [colors.red, colors.ink], 1.5), 0.13, [[0.1, 0], [0.38, 0]]);
  });
};

const fruitBowl: Food = (ctx, rand, colors) => {
  const [tone, a, turn] = rolls(rand, 3);
  const bowl = pick(colors.brights, tone);
  ctx.rotate(turn * TAU);
  piece(ctx, bowl, colors, () => ctx.arc(0, 0, 0.98, 0, TAU), 0.07, 0.13);
  disc(ctx, lerpColor(bowl, colors.ink, 0.4), 0, 0, 0.84);
  const outline = (color: string, x: number, y: number, r: number) => {
    disc(ctx, colors.gap, x, y, r + 0.03);
    disc(ctx, color, x, y, r);
    disc(ctx, withAlpha(colors.light, 0.55), x - r * 0.35, y - r * 0.35, r * 0.2);
  };
  const orange = nearestHue(colors.brights, 30);
  outline(a < 0.5 ? colors.green : colors.red, -0.38, -0.34, 0.36);
  outline(orange, 0.34, -0.4, 0.34);
  outline(colors.red, 0.02, 0.46, 0.35);
  ctx.lineCap = 'round';
  for (const [color, w] of [[colors.gap, 0.3], [colors.sun, 0.23]] as const) {
    ctx.strokeStyle = color;
    ctx.lineWidth = w;
    ctx.beginPath();
    ctx.arc(0.1, -0.24, 0.66, 0.35, 1.35);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(-0.08, -0.12, 0.62, 1.7, 2.7);
    if (w < 0.3) ctx.strokeStyle = lerpColor(colors.sun, colors.ink, 0.12);
    ctx.stroke();
  }
  for (const [x, y] of [[-0.38, -0.34], [0.02, 0.46]]) line(ctx, colors.ink, 0.05, [[x, y], [x + 0.07, y - 0.14]]);
};

const grapes: Food = (ctx, rand, colors) => {
  const [tone] = rolls(rand, 1);
  const color = tone < 0.6 ? colors.jam : colors.green;
  const spots: Dot[] = [[-0.45, -0.35], [-0.05, -0.45], [0.38, -0.35], [-0.6, 0.02], [-0.22, -0.05], [0.2, -0.05], [0.56, 0], [-0.35, 0.32], [0.04, 0.32], [0.38, 0.32], [-0.1, 0.64], [0.2, 0.66], [0.06, 0.92]];
  ctx.lineCap = 'round';
  line(ctx, lerpColor(colors.wicker, colors.ink, 0.3), 0.1, [[0, -0.5], [0.05, -0.95]]);
  for (const [x, y] of spots) disc(ctx, colors.gap, x, y, 0.29);
  for (const [x, y] of spots) {
    disc(ctx, lerpColor(color, colors.ink, 0.35), x, y, 0.23);
    disc(ctx, color, x - 0.02, y - 0.02, 0.2);
    disc(ctx, withAlpha(colors.light, 0.6), x - 0.08, y - 0.08, 0.05);
  }
  disc(ctx, colors.green === color ? lerpColor(color, colors.ink, 0.3) : colors.green, 0.28, -0.72, 0.28, 0.16, 0.5);
};

const cookie: Food = (ctx, rand, colors) => {
  const [turn, bite] = rolls(rand, 2);
  const draw = () => {
    piece(ctx, colors.crust, colors, () => ctx.arc(0, 0, 0.8, 0, TAU), 0.12, 0.1);
    for (const [x, y] of [[-0.35, -0.3], [0.2, -0.42], [0.42, 0.12], [-0.1, 0.1], [-0.42, 0.3], [0.14, 0.5]]) disc(ctx, contrastingColor(colors.crust, [colors.ink, colors.light], 1.8), x, y, 0.13);
  };
  ctx.rotate(turn * TAU);
  if (bite < 0.6) bitten(ctx, 0.78, 0, 0.24, Math.PI / 2, draw);
  else draw();
  for (const [x, y, r] of [[1.0, 0.2, 0.06], [1.05, -0.3, 0.045]]) disc(ctx, colors.crust, x, y, r);
};

const baguette: Food = (ctx, rand, colors) => {
  const [chunk] = rolls(rand, 1);
  piece(ctx, colors.crust, colors, () => ctx.ellipse(-0.06, 0, 0.94, 0.25, 0, 0, TAU), 0.06, 0.09);
  for (let i = 0; i < 5; i++) at(ctx, -0.66 + i * 0.3, 0, 0.7, 1, () => disc(ctx, colors.crumb, 0, 0, 0.19, 0.055));
  if (chunk < 0.7) {
    at(ctx, 0.6, 0.42, 0.5, 1, () => {
      piece(ctx, colors.crust, colors, () => ctx.ellipse(0, 0, 0.24, 0.22, 0, 0, TAU), 0.06, 0.06);
      disc(ctx, colors.crumb, 0, 0, 0.18, 0.16);
    });
  }
  for (const [x, y, r] of [[0.22, 0.42, 0.04], [0.32, 0.5, 0.03], [0.1, 0.52, 0.025]]) disc(ctx, colors.crust, x, y, r);
};

const cutlery: Food = (ctx, rand, colors) => {
  const [tone] = rolls(rand, 1);
  const cloth = pick(colors.brights, tone);
  const metal = contrastingColor(cloth, [lerpColor(colors.light, colors.ink, 0.12), colors.ink], 1.5);
  piece(ctx, cloth, colors, () => {
    ctx.moveTo(-0.5, -0.86);
    ctx.lineTo(0.52, -0.8);
    ctx.lineTo(0.48, 0.88);
    ctx.lineTo(-0.54, 0.82);
    ctx.closePath();
  }, 0.07);
  line(ctx, metal, 0.04, [[-0.4, -0.76], [0.42, -0.71], [0.38, 0.78], [-0.44, 0.72], [-0.4, -0.76]]);
  ctx.lineCap = 'round';
  line(ctx, metal, 0.1, [[-0.16, 0.6], [-0.16, -0.14]]);
  ctx.beginPath();
  for (const x of [-0.27, -0.16, -0.05]) {
    ctx.moveTo(x, -0.58);
    ctx.lineTo(x, -0.26);
  }
  ctx.lineWidth = 0.06;
  ctx.stroke();
  line(ctx, metal, 0.13, [[-0.24, -0.22], [-0.08, -0.22]]);
  line(ctx, metal, 0.1, [[0.18, 0.6], [0.18, 0.0]]);
  disc(ctx, metal, 0.17, -0.28, 0.085, 0.33);
};

/** The wicker basket: one lid closed, one open on bottle, bread and apples. */
const basket: Food = (ctx, rand, colors) => {
  const [cloth, bottle] = rolls(rand, 2);
  const { wicker, ink, light, gap } = colors;
  const dark = lerpColor(wicker, ink, 0.42);
  const body = () => ctx.roundRect(-1, -0.66, 2, 1.32, 0.3);
  piece(ctx, wicker, colors, body, 0.06, 0.13);
  ctx.save();
  ctx.beginPath();
  body();
  ctx.clip();
  // Upright canes with the split willow woven over and under them
  ctx.lineCap = 'round';
  for (let row = 0; row < 8; row++) {
    const y = -0.58 + row * 0.166;
    for (let col = 0; col < 8; col++) {
      const x = -1.12 + col * 0.33 + (row % 2) * 0.165;
      line(ctx, dark, 0.125, [[x - 0.105, y], [x + 0.105, y]]);
      line(ctx, lerpColor(wicker, light, 0.25), 0.085, [[x - 0.105, y - 0.008], [x + 0.105, y - 0.008]]);
    }
  }
  ctx.strokeStyle = dark;
  ctx.lineWidth = 0.09;
  ctx.beginPath();
  ctx.roundRect(-0.98, -0.64, 1.96, 1.28, 0.28);
  ctx.stroke();
  ctx.beginPath();
  ctx.roundRect(0.03, -0.54, 0.85, 1.08, 0.2);
  ctx.fillStyle = lerpColor(wicker, ink, 0.68);
  ctx.fill();
  ctx.clip();
  const napkin = pick(colors.brights, cloth);
  const pale = contrastingColor(napkin, [light, ink], 1.6);
  ctx.save();
  ctx.translate(0.5, 0.35);
  ctx.rotate(0.35);
  ctx.fillStyle = pale;
  ctx.fillRect(-0.7, -0.05, 1.4, 1);
  ctx.fillStyle = withAlpha(napkin, 0.55);
  for (let i = 0; i < 6; i++) ctx.fillRect(-0.7 + i * 0.25, -0.05, 0.125, 1);
  for (let i = 0; i < 4; i++) ctx.fillRect(-0.7, -0.05 + i * 0.25, 1.4, 0.125);
  ctx.restore();
  at(ctx, 0.3, -0.1, -0.2, 1, () => {
    disc(ctx, gap, 0, -0.1, 0.17, 0.5);
    disc(ctx, colors.crust, 0, -0.1, 0.14, 0.47);
    for (const y of [-0.36, -0.14, 0.08]) at(ctx, 0, y, -0.6, 1, () => disc(ctx, colors.crumb, 0, 0, 0.11, 0.035));
  });
  const glass = contrastingColor(dark, [bottle < 0.5 ? colors.green : colors.jam, light], 1.4);
  at(ctx, 0.62, -0.1, 0.12, 1, () => {
    for (const [color, grow] of [[gap, 0.03], [glass, 0]] as const) {
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.roundRect(-0.12 - grow, -0.12 - grow, 0.24 + grow * 2, 0.6, 0.08);
      ctx.roundRect(-0.05 - grow, -0.46 - grow, 0.1 + grow * 2, 0.4, 0.03);
      ctx.fill();
    }
    ctx.fillStyle = light;
    ctx.fillRect(-0.12, 0.05, 0.24, 0.2);
  });
  disc(ctx, gap, 0.42, 0.28, 0.17);
  disc(ctx, colors.red, 0.42, 0.28, 0.145);
  ctx.restore();
  // Handle, folded over the middle
  ctx.lineCap = 'round';
  const handle = () => {
    ctx.beginPath();
    ctx.moveTo(-0.03, -0.72);
    ctx.quadraticCurveTo(-0.14, 0, -0.03, 0.72);
    ctx.stroke();
  };
  for (const [color, w] of [[gap, 0.2], [dark, 0.14], [wicker, 0.07]] as const) {
    ctx.strokeStyle = color;
    ctx.lineWidth = w;
    handle();
  }
};

const ukulele: Food = (ctx, rand, colors) => {
  const [tone] = rolls(rand, 1);
  const body = pick(colors.brights, tone);
  const dark = contrastingColor(body, [colors.ink, colors.light], 1.8);
  piece(ctx, dark, colors, () => {
    ctx.roundRect(0.05, -0.075, 0.72, 0.15, 0.03);
    ctx.roundRect(0.74, -0.12, 0.26, 0.24, 0.05);
  }, 0.06, 0.06);
  piece(ctx, body, colors, () => {
    ctx.moveTo(-0.96, 0);
    ctx.bezierCurveTo(-0.98, -0.42, -0.5, -0.46, -0.32, -0.27);
    ctx.bezierCurveTo(-0.16, -0.18, -0.12, -0.34, 0.06, -0.28);
    ctx.bezierCurveTo(0.22, -0.2, 0.22, 0.2, 0.06, 0.28);
    ctx.bezierCurveTo(-0.12, 0.34, -0.16, 0.18, -0.32, 0.27);
    ctx.bezierCurveTo(-0.5, 0.46, -0.98, 0.42, -0.96, 0);
  }, 0.06, 0.08);
  disc(ctx, dark, -0.18, 0, 0.12);
  ctx.fillStyle = dark;
  ctx.fillRect(-0.7, -0.13, 0.06, 0.26);
  ctx.strokeStyle = contrastingColor(dark, [colors.light, colors.ink], 1.8);
  ctx.lineWidth = 0.014;
  ctx.beginPath();
  for (const y of [-0.045, -0.015, 0.015, 0.045]) {
    ctx.moveTo(-0.67, y);
    ctx.lineTo(0.78, y);
  }
  ctx.stroke();
  for (const [x, y] of [[0.8, -0.14], [0.92, -0.14], [0.8, 0.14], [0.92, 0.14]]) disc(ctx, body, x, y, 0.045);
};

const strawHat: Food = (ctx, rand, colors) => {
  const [tone, turn] = rolls(rand, 2);
  const straw = colors.crumb === colors.light ? colors.crust : lerpColor(colors.crust, colors.light, 0.3);
  const ribbon = pick(colors.brights, tone);
  piece(ctx, straw, colors, () => ctx.ellipse(0, 0, 1, 0.92, 0, 0, TAU), 0.06, 0.12);
  const weave = lerpColor(straw, colors.ink, 0.2);
  for (const r of [0.9, 0.78, 0.66]) {
    ctx.strokeStyle = weave;
    ctx.lineWidth = 0.022;
    ctx.beginPath();
    ctx.ellipse(0, 0, r, r * 0.92, 0, 0, TAU);
    ctx.stroke();
  }
  ctx.rotate(turn * TAU);
  disc(ctx, ribbon, 0, 0, 0.55, 0.52);
  fillPoly(ctx, ribbon, [[0.4, 0.1], [0.95, 0.42], [0.84, 0.56], [0.7, 0.52], [0.34, 0.3]]);
  disc(ctx, straw, 0, 0, 0.44, 0.41);
  for (const r of [0.33, 0.2, 0.08]) ring(ctx, weave, 0.022, 0, 0, r);
};

const BIG: readonly Food[] = [basket, cake, melonHalf, pie, fruitBowl, basket, cake, ukulele];
const MEDIUM: readonly Food[] = [sandwich, melonSlice, cup, cheese, baguette, sandwich, lemonade, melonSlice, cutlery, strawHat];
const SMALL: readonly Food[] = [strawberry, cookie, grapes, strawberry, cookie];

// ── The blanket ─────────────────────────────────────────────────────────────

interface Fold {
  /** A place on the fold and its direction, in the blanket's own space. */
  x: number;
  y: number;
  angle: number;
  long: number;
  wide: number;
  pull: number;
  slide: number;
}

interface Blanket {
  x: number;
  y: number;
  turn: number;
  halfW: number;
  halfH: number;
  level: number;
  rand: Rand;
}

const reachOf = (fold: Fold, s: number) => Math.max(0, 1 - (s / fold.long) ** 2);

/** Where a point of the flat cloth lies once the cloth is folded and wrinkled. */
function crease(folds: readonly Fold[], x: number, y: number): Dot {
  let [dx, dy] = [0, 0];
  for (const fold of folds) {
    const [cos, sin] = [Math.cos(fold.angle), Math.sin(fold.angle)];
    const s = (x - fold.x) * cos + (y - fold.y) * sin;
    const d = -(x - fold.x) * sin + (y - fold.y) * cos;
    const reach = reachOf(fold, s);
    const pull = -fold.pull * reach * Math.tanh(d / fold.wide) * Math.exp(-((d / (fold.wide * 7)) ** 2));
    const slide = fold.slide * reach * Math.exp(-((d / (fold.wide * 1.5)) ** 2));
    dx += -sin * pull + cos * slide;
    dy += cos * pull + sin * slide;
  }
  return [x + dx, y + dy];
}

type Check = readonly [number, number, number];

/** Bands along one side as [from, to, tone] with tone 0 for the main and 1 for the second colour. */
function checks(kind: number, half: number): Check[] {
  const size = [0.05, 0.075, 0.056, 0.13, 0.036][kind];
  const count = Math.max(3, Math.round((half * 2) / size / 2) * 2 + 1);
  const step = (half * 2) / count;
  const result: Check[] = [];
  for (let i = 0; i < count; i++) {
    const from = -half + i * step;
    if (kind === 2) {
      // Windowpane: thin lines in two colours
      result.push([from + step * 0.36, from + step * 0.64, i % 2]);
    } else if (kind === 3) {
      result.push([from + step * 0.08, from + step * 0.5, 0], [from + step * 0.66, from + step * 0.72, 1], [from + step * 0.8, from + step * 0.86, 1]);
    } else if (i % 2 === 0) result.push([from, from + step, 0]);
  }
  return result;
}

function drawBlanket(ctx: Ctx, blanket: Blanket, amount: number, colors: Colors, px: number) {
  const { halfW, halfH, rand } = blanket;
  const [kindRoll, a, b, cornerRoll, turned, fringe] = rolls(rand, 6);
  const main = pick(colors.brights, a);
  const cloth = contrastingColor(main, [colors.light, colors.ink], 1.6);
  const second = contrastingColor(cloth, [pick(withoutColor(colors.brights, main), b), main], 1.5);
  const kind = Math.floor(kindRoll * 5);
  const foldRand = forkRand(rand);
  // The cloth was pulled one way, so its folds run roughly side by side.
  const drawn = foldRand() * Math.PI;
  const folds: Fold[] = Array.from({ length: 5 }, (_, i) => {
    const [fx, fy, angle, long, wide, pull, slide] = rolls(foldRand, 7);
    const strong = i < 2 ? 1 : 0.6;
    const across = ((i - 2) / 2 + (fx - 0.5) * 0.35) * 0.82;
    const along = (fy - 0.5) * 0.9;
    return {
      x: (-Math.sin(drawn) * across + Math.cos(drawn) * along) * halfW,
      y: (Math.cos(drawn) * across + Math.sin(drawn) * along) * halfH,
      angle: drawn + (angle - 0.5) * 0.7,
      long: (0.12 + long * 0.14) * (i < 2 ? 1.9 : 1),
      wide: (0.012 + wide * 0.012) * (0.6 + strong * 0.5),
      pull: (0.009 + pull * 0.012) * strong * (0.25 + amount * 1.5),
      slide: (slide - 0.5) * 0.09 * strong * amount * 1.4,
    };
  });
  const at2 = (x: number, y: number): Dot => crease(folds, x, y);
  const steps = 22;
  const xs = range(-halfW, halfW, steps);
  const ys = range(-halfH, halfH, steps);
  const back = [...xs].reverse();
  const up = [...ys].reverse();

  // One corner is folded over and shows the plain back.
  const flap = cornerRoll < 0.3 + amount * 0.5 ? 0.1 + 0.1 * turned : 0;
  const outline = (): Dot[] => [
    ...xs.map((x) => at2(x, -halfH)),
    ...ys.filter((y) => y < halfH - flap).map((y) => at2(halfW, y)),
    ...(flap > 0 ? [at2(halfW, halfH - flap), at2(halfW - flap, halfH)] : [at2(halfW, halfH)]),
    ...back.filter((x) => x < halfW - flap).map((x) => at2(x, halfH)),
    ...up.map((y) => at2(-halfW, y)),
  ];
  const edge = outline();
  ctx.save();
  // The shadow falls the same way for every blanket.
  const [sx, sy] = [Math.cos(0.7 - blanket.turn) * 0.022, Math.sin(0.7 - blanket.turn) * 0.022];
  fillPoly(ctx, colors.shade, edge.map(([x, y]) => [x + sx, y + sy] as const));
  if (fringe < 0.6 && px < 0.004) {
    ctx.strokeStyle = contrastingColor(colors.grass, [lerpColor(cloth, main, 0.25), cloth], 1.3);
    ctx.lineWidth = 0.0045;
    ctx.beginPath();
    for (const x of [-1, 1]) {
      for (let y = -halfH + 0.006; y < halfH - (x > 0 ? flap : 0); y += 0.0125) {
        const [ex, ey] = at2(x * halfW, y);
        ctx.moveTo(ex, ey);
        ctx.lineTo(ex + x * 0.024, ey + 0.004 * Math.sin(y * 300));
      }
    }
    ctx.stroke();
  }
  ctx.beginPath();
  edge.forEach(([x, y]) => ctx.lineTo(x, y));
  ctx.closePath();
  ctx.lineJoin = 'round';
  ctx.strokeStyle = colors.gap;
  ctx.lineWidth = 0.009;
  ctx.stroke();
  ctx.fillStyle = cloth;
  ctx.fill();
  ctx.clip();
  const strength = kind === 2 ? 0.85 : 0.52;
  for (const [from, to, tone] of checks(kind, halfW)) {
    fillPoly(ctx, withAlpha(tone ? second : main, strength), [...ys.map((y) => at2(from, y)), ...up.map((y) => at2(to, y))]);
  }
  for (const [from, to, tone] of checks(kind, halfH)) {
    fillPoly(ctx, withAlpha(tone ? second : main, strength), [...xs.map((x) => at2(x, from)), ...back.map((x) => at2(x, to))]);
  }
  // Each fold has a lit side and a shaded side that taper off at both ends.
  for (const fold of folds) {
    const [cos, sin] = [Math.cos(fold.angle), Math.sin(fold.angle)];
    const lit = Math.sin(fold.angle + blanket.turn - 0.75) > 0 ? 1 : -1;
    const strip = (from: number, to: number, color: string) => {
      const along = range(-fold.long, fold.long, 12);
      const side = (offset: number) => along.map((s): Dot => {
        const d = offset * fold.wide * Math.sqrt(reachOf(fold, s)) + fold.wide * 0.8 * Math.sin((s / fold.long) * 2.4);
        return [fold.x + s * cos - d * sin, fold.y + s * sin + d * cos];
      });
      fillPoly(ctx, color, [...side(from), ...side(to).reverse()]);
    };
    const tone = Math.min(1, 0.35 + amount);
    strip(0, lit * 2.6, withAlpha(colors.ink, 0.12 * tone));
    strip(0, lit * 1.1, withAlpha(colors.ink, 0.22 * tone));
    strip(0, -lit, withAlpha(colors.light, 0.42 * tone));
  }
  ctx.restore();
  if (flap > 0) {
    const [p, q] = [at2(halfW, halfH - flap), at2(halfW - flap, halfH)];
    const tip: Dot = [halfW - flap * 0.94, halfH - flap * 0.94];
    const shape = (d: number): void => {
      ctx.beginPath();
      ctx.moveTo(p[0] + d, p[1] + d);
      ctx.quadraticCurveTo((p[0] + tip[0]) / 2, (p[1] + tip[1]) / 2 - flap * 0.08 + d, tip[0] + d, tip[1] + d);
      ctx.quadraticCurveTo((q[0] + tip[0]) / 2 - flap * 0.08 + d, (q[1] + tip[1]) / 2, q[0] + d, q[1] + d);
      ctx.closePath();
    };
    shape(-0.012);
    ctx.fillStyle = withAlpha(colors.ink, 0.28);
    ctx.fill();
    shape(0);
    ctx.strokeStyle = colors.gap;
    ctx.lineWidth = 0.007;
    ctx.stroke();
    ctx.fillStyle = lerpColor(cloth, main, 0.62);
    ctx.fill();
    line(ctx, withAlpha(colors.light, 0.45), 0.006, [[mix(p[0], tip[0], 0.12), mix(p[1], tip[1], 0.12)], [mix(tip[0], p[0], 0.12), mix(tip[1], p[1], 0.12)]]);
  }
}

/** Ants walk in a row over the cloth towards a crumb. */
function drawAnts(ctx: Ctx, rand: Rand, blanket: Blanket, colors: Colors) {
  const [side, bend, sway, end] = rolls(rand, 4);
  const { halfW, halfH } = blanket;
  const from: Dot = side < 0.5 ? [-halfW - 0.12, (bend - 0.5) * halfH] : [(bend - 0.5) * halfW, halfH + 0.12];
  const to: Dot = [(end - 0.5) * halfW, (sway - 0.5) * halfH];
  const control: Dot = [mix(from[0], to[0], 0.5) + (sway - 0.5) * 0.3, mix(from[1], to[1], 0.5) + (bend - 0.5) * 0.3];
  const count = 13;
  const spot = (t: number): Dot => [
    (1 - t) ** 2 * from[0] + 2 * t * (1 - t) * control[0] + t * t * to[0],
    (1 - t) ** 2 * from[1] + 2 * t * (1 - t) * control[1] + t * t * to[1],
  ];
  for (let i = 0; i < count; i++) {
    const [x, y] = spot(i / count);
    const [x2, y2] = spot((i + 0.5) / count);
    at(ctx, x, y, Math.atan2(y2 - y, x2 - x), 0.0085, () => {
      for (const [color, grow] of [[colors.light, 0.4], [colors.ink, 0]] as const) {
        ctx.strokeStyle = color;
        ctx.lineWidth = 0.16 + grow;
        ctx.beginPath();
        for (const k of [-0.35, 0, 0.35]) {
          ctx.moveTo(k * 0.6, 0);
          ctx.lineTo(k * 1.8, -0.75);
          ctx.moveTo(k * 0.6, 0);
          ctx.lineTo(k * 1.8, 0.75);
        }
        ctx.stroke();
        disc(ctx, color, -0.75, 0, 0.5 + grow / 2, 0.36 + grow / 2);
        disc(ctx, color, 0, 0, 0.28 + grow / 2, 0.22 + grow / 2);
        disc(ctx, color, 0.55, 0, 0.32 + grow / 2, 0.3 + grow / 2);
      }
      if (i % 3 === 2) disc(ctx, colors.crust, 1.1, 0, 0.4);
    });
  }
}

// ── On the grass ────────────────────────────────────────────────────────────

function drawSquirrel(ctx: Ctx, rand: Rand, colors: Colors) {
  const [flip, tone] = rolls(rand, 2);
  const fur = contrastingColor(colors.grass, [nearestHue(colors.brights, tone < 0.6 ? 12 : 30), nearestHue(colors.brights, 4), nearestHue(colors.brights, 24), colors.light, colors.ink], 1.4);
  const belly = lerpColor(fur, colors.light, 0.65);
  const dark = contrastingColor(fur, [colors.ink, colors.light], 2);
  ctx.scale(flip < 0.5 ? -1 : 1, 1);
  const cut = (color: string, trace: () => void) => piece(ctx, color, colors, trace, 0.07, 0);
  disc(ctx, colors.shade, 0.05, 0.86, 0.72, 0.12);
  cut(fur, () => {
    ctx.moveTo(-0.12, 0.8);
    ctx.bezierCurveTo(-0.9, 0.86, -1.04, 0.2, -0.78, -0.2);
    ctx.bezierCurveTo(-0.62, -0.46, -0.72, -0.62, -0.92, -0.6);
    ctx.bezierCurveTo(-0.84, -1.0, -0.24, -0.98, -0.2, -0.5);
    ctx.bezierCurveTo(-0.16, -0.1, -0.36, 0.1, -0.2, 0.5);
    ctx.closePath();
  });
  ctx.strokeStyle = belly;
  ctx.lineWidth = 0.07;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(-0.36, 0.62);
  ctx.bezierCurveTo(-0.74, 0.5, -0.66, 0.1, -0.5, -0.16);
  ctx.bezierCurveTo(-0.4, -0.36, -0.42, -0.6, -0.56, -0.72);
  ctx.stroke();
  cut(fur, () => {
    ctx.moveTo(0.1, -0.24);
    ctx.bezierCurveTo(-0.3, 0.02, -0.38, 0.6, -0.14, 0.86);
    ctx.lineTo(0.42, 0.86);
    ctx.bezierCurveTo(0.6, 0.86, 0.56, 0.72, 0.42, 0.72);
    ctx.bezierCurveTo(0.52, 0.4, 0.5, 0.0, 0.36, -0.2);
    ctx.closePath();
  });
  disc(ctx, belly, 0.28, 0.32, 0.15, 0.32, 0.1);
  cut(fur, () => {
    ctx.moveTo(0.02, -0.72);
    ctx.lineTo(0.04, -0.98);
    ctx.quadraticCurveTo(0.2, -0.86, 0.22, -0.72);
    ctx.bezierCurveTo(0.5, -0.7, 0.66, -0.52, 0.72, -0.38);
    ctx.bezierCurveTo(0.72, -0.24, 0.5, -0.16, 0.3, -0.16);
    ctx.bezierCurveTo(-0.08, -0.16, -0.14, -0.52, 0.02, -0.72);
  });
  disc(ctx, dark, 0.38, -0.48, 0.055, 0.065);
  disc(ctx, dark, 0.71, -0.37, 0.045);
  ctx.strokeStyle = fur;
  ctx.lineWidth = 0.12;
  line(ctx, dark, 0.14, [[0.2, 0.06], [0.46, 0.1]]);
  line(ctx, fur, 0.1, [[0.18, 0.05], [0.46, 0.09]]);
  disc(ctx, colors.crust, 0.58, 0.06, 0.12, 0.14);
  disc(ctx, dark, 0.58, -0.03, 0.13, 0.06);
  ctx.strokeStyle = dark;
  ctx.lineWidth = 0.035;
  ctx.beginPath();
  ctx.arc(0.08, 0.66, 0.24, -1.6, 0.4);
  ctx.stroke();
}

function drawKite(ctx: Ctx, rand: Rand, colors: Colors) {
  const [a, b] = rolls(rand, 2);
  const first = pick(colors.brights, a);
  const second = contrastingColor(first, [pick(withoutColor(colors.brights, first), b), colors.light, colors.ink], 1.4);
  ctx.lineCap = 'round';
  ctx.strokeStyle = contrastingColor(colors.grass, [colors.light, colors.ink], 1.6);
  ctx.lineWidth = 0.035;
  ctx.beginPath();
  ctx.moveTo(0, 0.42);
  ctx.bezierCurveTo(0.3, 0.6, -0.2, 0.72, 0.1, 0.92);
  ctx.bezierCurveTo(0.34, 1.08, 0.62, 0.86, 0.8, 0.98);
  ctx.stroke();
  for (const [x, y, turn] of [[0.07, 0.6, 0.5], [0.1, 0.92, 0.6], [0.5, 0.95, -0.2]]) {
    at(ctx, x, y, turn, 0.13, () => fillPoly(ctx, first, [[-1, -0.6], [0, 0], [1, -0.6], [1, 0.6], [0, 0], [-1, 0.6]]));
  }
  const tips: Dot[] = [[0, -0.98], [0.62, -0.34], [0, 0.42], [-0.62, -0.34]];
  piece(ctx, first, colors, () => tips.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y))), 0.07, 0.08);
  fillPoly(ctx, second, [tips[0], tips[1], [0, -0.34]]);
  fillPoly(ctx, second, [tips[2], tips[3], [0, -0.34]]);
  line(ctx, colors.gap, 0.035, [tips[0], tips[2]]);
  line(ctx, colors.gap, 0.035, [tips[1], tips[3]]);
}

function drawShoes(ctx: Ctx, rand: Rand, colors: Colors) {
  const [tone, splay] = rolls(rand, 2);
  const upper = contrastingColor(colors.grass, [pick(colors.brights, tone), colors.light, colors.ink], 1.4);
  const lace = contrastingColor(upper, [colors.light, colors.ink], 1.6);
  for (const s of [-1, 1]) {
    at(ctx, s * 0.36, s * 0.07, s * (0.06 + splay * 0.2), 1, () => {
      piece(ctx, lerpColor(upper, colors.light, 0.75), colors, () => {
        ctx.moveTo(0, -0.88);
        ctx.bezierCurveTo(0.38, -0.88, 0.32, -0.3, 0.26, 0.1);
        ctx.bezierCurveTo(0.34, 0.9, -0.34, 0.9, -0.26, 0.1);
        ctx.bezierCurveTo(-0.32, -0.3, -0.38, -0.88, 0, -0.88);
      }, 0.07, 0.08);
      ctx.fillStyle = upper;
      ctx.beginPath();
      ctx.moveTo(-0.24, -0.5);
      ctx.quadraticCurveTo(0, -0.66, 0.24, -0.5);
      ctx.bezierCurveTo(0.24, -0.2, 0.2, 0, 0.21, 0.2);
      ctx.bezierCurveTo(0.26, 0.76, -0.26, 0.76, -0.21, 0.2);
      ctx.bezierCurveTo(-0.2, 0, -0.24, -0.2, -0.24, -0.5);
      ctx.fill();
      disc(ctx, lerpColor(upper, colors.ink, 0.6), 0, 0.33, 0.14, 0.25);
      ctx.strokeStyle = lace;
      ctx.lineWidth = 0.05;
      ctx.beginPath();
      for (const y of [-0.36, -0.22, -0.08]) {
        ctx.moveTo(-0.12, y);
        ctx.lineTo(0.12, y + 0.03);
      }
      ctx.stroke();
    });
  }
}

function drawBall(ctx: Ctx, rand: Rand, colors: Colors) {
  const [tone, turn] = rolls(rand, 2);
  const color = pick(colors.brights, tone);
  const other = contrastingColor(color, [colors.light, colors.ink], 1.5);
  piece(ctx, other, colors, () => ctx.arc(0, 0, 0.75, 0, TAU), 0.07, 0.16);
  ctx.rotate(turn * TAU);
  ctx.fillStyle = color;
  for (let i = 0; i < 3; i++) {
    const from = (i / 3) * TAU;
    ctx.beginPath();
    ctx.moveTo(-0.1, -0.1);
    ctx.quadraticCurveTo(Math.cos(from - 0.3) * 0.45, Math.sin(from - 0.3) * 0.45, Math.cos(from) * 0.75, Math.sin(from) * 0.75);
    ctx.arc(0, 0, 0.75, from, from + TAU / 6);
    ctx.quadraticCurveTo(Math.cos(from + 0.7) * 0.45, Math.sin(from + 0.7) * 0.45, -0.1, -0.1);
    ctx.fill();
  }
}

function drawFlower(ctx: Ctx, rand: Rand, colors: Colors) {
  const [tone, turn, kind] = rolls(rand, 3);
  const petal = contrastingColor(colors.grass, [tone < 0.6 ? colors.light : pick(colors.brights, tone), colors.light, colors.ink], 1.35);
  const heart = contrastingColor(petal, [colors.sun, colors.ink, colors.light], 1.3);
  if (kind < 0.36) {
    // A tuft of grass
    ctx.lineCap = 'round';
    ctx.strokeStyle = colors.blade;
    ctx.lineWidth = 0.17;
    ctx.beginPath();
    for (const x of [-0.6, -0.2, 0.2, 0.6]) {
      ctx.moveTo(x * 0.4, 0.6);
      ctx.quadraticCurveTo(x * 0.5, -0.1, x * 1.2, -0.75 + Math.abs(x) * 0.6);
    }
    ctx.stroke();
    return;
  }
  const count = kind < 0.75 ? 8 : 5;
  ctx.rotate(turn * TAU);
  for (let i = 0; i < count; i++) {
    const angle = (i / count) * TAU;
    disc(ctx, petal, Math.cos(angle) * 0.55, Math.sin(angle) * 0.55, 0.4, count === 8 ? 0.2 : 0.32, angle);
  }
  disc(ctx, heart, 0, 0, 0.28);
}

// ── Guests at the edge of the picture ───────────────────────────────────────

/** An arm that reaches in along +x with something good in its hand. */
function drawArm(ctx: Ctx, rand: Rand, colors: Colors) {
  const [skinRoll, sleeveRoll, what, long, cuff] = rolls(rand, 5);
  const skin = pick(colors.skins, skinRoll);
  const sleeve = contrastingColor(skin, [pick(colors.brights, sleeveRoll), colors.light, colors.ink], 1.4);
  const reach = 0.02 + long * 0.05;
  ctx.translate(reach, 0);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  const shade = withAlpha(colors.ink, 0.28);
  line(ctx, shade, 0.045, [[-0.3, 0.05], [0.17, 0.025]]);
  const held: Food = pick([strawberry, cup, cookie, strawberry], what);
  const holdsCup = held === cup;
  if (holdsCup) at(ctx, 0.245, 0, 0.4, 0.05, () => held(ctx, rand, colors));
  for (const [color, grow] of [[colors.gap, 0.01], [skin, 0]] as const) {
    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    ctx.lineWidth = 0.04 + grow;
    ctx.beginPath();
    ctx.moveTo(-0.3, 0.03);
    ctx.lineTo(0.13, 0);
    ctx.stroke();
    disc(ctx, color, 0.158, 0, 0.032 + grow / 2, 0.027 + grow / 2);
    ctx.lineWidth = 0.0145 + grow;
    ctx.beginPath();
    ctx.moveTo(0.15, -0.016);
    ctx.quadraticCurveTo(0.17, -0.036, 0.202, -0.022);
    for (const [y, x] of [[-0.012, 0.21], [0.004, 0.214], [0.019, 0.204]]) {
      ctx.moveTo(0.17, y);
      ctx.lineTo(x, y * 0.75);
    }
    ctx.stroke();
  }
  if (!holdsCup) at(ctx, 0.224, -0.008, -Math.PI / 2 + 0.2, 0.024, () => held(ctx, rand, colors));
  line(ctx, lerpColor(skin, colors.ink, 0.25), 0.0025, [[0.178, -0.004], [0.196, -0.004]]);
  line(ctx, lerpColor(skin, colors.ink, 0.25), 0.0025, [[0.178, 0.011], [0.196, 0.009]]);
  const end = cuff < 0.5 ? 0.09 : -0.05;
  const sleeveShape = () => {
    ctx.moveTo(-0.35, -0.018);
    ctx.lineTo(end, -0.032);
    ctx.quadraticCurveTo(end + 0.012, 0.002, end, 0.036);
    ctx.lineTo(-0.35, 0.082);
    ctx.closePath();
  };
  ctx.beginPath();
  sleeveShape();
  ctx.strokeStyle = colors.gap;
  ctx.lineWidth = 0.009;
  ctx.stroke();
  ctx.fillStyle = sleeve;
  ctx.fill();
  const stripe = contrastingColor(sleeve, [colors.light, colors.ink], 1.5);
  for (const x of [end - 0.014, end - 0.05, end - 0.086, end - 0.122, end - 0.158]) line(ctx, stripe, 0.0075, [[x, -0.022], [x + 0.004, 0.034]]);
}

/** Two legs in socks that stretch into the picture along +x. */
function drawLegs(ctx: Ctx, rand: Rand, colors: Colors) {
  const [trouserRoll, sockRoll, crossed, striped] = rolls(rand, 4);
  const trouser = contrastingColor(colors.grass, [pick(colors.brights, trouserRoll), colors.ink, colors.light], 1.3);
  const sock = contrastingColor(trouser, [pick(withoutColor(colors.brights, trouser), sockRoll), colors.light], 1.3);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  const legs: [Dot, Dot, number][] = crossed < 0.45
    ? [[[-0.3, -0.045], [0.12, 0.022], 0.16], [[-0.3, 0.055], [0.14, -0.016], -0.2]]
    : [[[-0.3, -0.04], [0.13, -0.038], -0.24], [[-0.3, 0.045], [0.12, 0.042], 0.22]];
  for (const [from, to, toe] of legs) {
    const turn = Math.atan2(to[1] - from[1], to[0] - from[0]);
    at(ctx, to[0], to[1], turn, 1, () => {
      line(ctx, withAlpha(colors.ink, 0.28), 0.06, [[-0.42, 0.02], [0, 0.018]]);
      for (const [color, grow] of [[colors.gap, 0.005], [sock, 0]] as const) {
        line(ctx, color, 0.04 + grow * 2, [[-0.12, 0], [0.015, 0]]);
        ctx.save();
        ctx.translate(0.015, 0);
        ctx.rotate(toe);
        disc(ctx, color, 0.042, 0, 0.052 + grow, 0.026 + grow);
        ctx.restore();
      }
      const second = contrastingColor(sock, [colors.light, colors.ink], 1.4);
      for (const x of striped < 0.5 ? [-0.045, -0.025] : [-0.045, -0.026, -0.007, 0.012]) line(ctx, second, 0.007, [[x, -0.017], [x, 0.017]]);
      ctx.save();
      ctx.translate(0.015, 0);
      ctx.rotate(toe);
      ctx.fillStyle = second;
      ctx.beginPath();
      ctx.ellipse(0.042, 0, 0.052, 0.026, 0, -0.75, 0.75);
      ctx.fill();
      ctx.restore();
      ctx.beginPath();
      ctx.moveTo(-0.45, -0.045);
      ctx.lineTo(-0.06, -0.033);
      ctx.lineTo(-0.06, 0.033);
      ctx.lineTo(-0.45, 0.045);
      ctx.closePath();
      ctx.strokeStyle = colors.gap;
      ctx.lineWidth = 0.009;
      ctx.stroke();
      ctx.fillStyle = trouser;
      ctx.fill();
      line(ctx, lerpColor(trouser, colors.light, 0.4), 0.012, [[-0.068, -0.026], [-0.068, 0.026]]);
    });
  }
}

// scheme-mode: semantic — grass is a tint of bg and the greenest colour, cloths and food use all fgColors
export const picnicBlanketSpread: PatternGenerator = {
  name: 'picnic-blanket-spread',
  displayName: 'Picnic Blanket Spread',
  description:
    'Wrinkled gingham and checked blankets overlap on the grass, laid with sandwiches, melon, cake, a wicker basket and cups, while ants march, a squirrel looks on and hands reach in. Summer picnic from above, plaid, food.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const blanketSize = getParam(options, paramDefs, 'blanketSize');
    const foodMix = getParam(options, paramDefs, 'foodMix');
    const amount = getParam(options, paramDefs, 'folds');
    const granularity = getParam(options, paramDefs, 'granularity');

    const place = forkPlaces(rand);
    const byLight = [bg, ...fgColors].sort((a, b) => contrastRatio(b, '#000000') - contrastRatio(a, '#000000'));
    const light = byLight[0];
    const ink = byLight[byLight.length - 1];
    const dark = contrastRatio(bg, '#000000') < 4.5;
    const green = nearestHue(fgColors, 140);
    const grass = lerpColor(bg, green, fgColors.length < 2 ? 0.16 : dark ? 0.26 : 0.42);
    const visible = fgColors.filter((color) => contrastRatio(color, light) >= 1.5 || contrastRatio(color, ink) >= 1.5);
    const brights = visible.length > 0 ? visible : fgColors;
    const crust = lerpColor(nearestHue(fgColors, 34), light, 0.25);
    const plate = lerpColor(light, ink, dark ? 0.02 : 0.03);
    const colors: Colors = {
      gap: lerpColor(bg, light, dark ? 0 : 0.6),
      grass,
      blade: lerpColor(grass, green, fgColors.length < 2 ? 0.3 : 0.45),
      shade: lerpColor(grass, ink, 0.4),
      light,
      ink,
      brights,
      red: nearestHue(fgColors, 6),
      green,
      crust,
      crumb: lerpColor(crust, light, 0.72),
      jam: nearestHue(fgColors, 310),
      sun: nearestHue(fgColors, 46),
      plate,
      rim: lerpColor(plate, ink, 0.18),
      wicker: lerpColor(nearestHue(fgColors, 30), light, 0.3),
      skins: hasWarmth(fgColors) ? ['#f0c39c', '#d99a6c', '#a9683f', '#7a4527'] : [lerpColor(light, brights[0], 0.2), lerpColor(light, ink, 0.4), lerpColor(light, brights[0], 0.45)],
    };

    ctx.fillStyle = grass;
    ctx.fillRect(0, 0, options.width, options.height);
    const { width, height } = enterVisibleFrame(ctx, options);
    const unit = Math.min(width, height) / granularity;
    const reachX = width / 2 / unit;
    const reachY = height / 2 / unit;
    const px = 1 / unit;

    // ── Where the blankets lie
    const cellX = 0.79 * blanketSize;
    const cellY = 0.67 * blanketSize;
    const [shiftX, shiftY] = [place(0)(), place(1)()];
    const margin = 0.6 * blanketSize + 0.1;
    const blankets: Blanket[] = [];
    for (let row = Math.floor((-reachY - margin) / cellY) - 1; row * cellY < reachY + margin; row++) {
      for (let col = Math.floor((-reachX - margin) / cellX) - 1; (col - 1) * cellX < reachX + margin; col++) {
        const own = place(2, col, row);
        const [jx, jy, turn, w, h, level] = rolls(own, 6);
        const x = (col + shiftX + (row & 1) * 0.5 + (jx - 0.5) * 0.24) * cellX;
        const y = (row + shiftY + (jy - 0.5) * 0.24) * cellY;
        if (Math.abs(x) > reachX + margin || Math.abs(y) > reachY + margin) continue;
        blankets.push({ x, y, turn: (turn - 0.5) * 1.5, halfW: (0.31 + w * 0.09) * blanketSize, halfH: (0.25 + h * 0.07) * blanketSize, level, rand: forkRand(own) });
      }
    }
    blankets.sort((a, b) => a.level - b.level);
    const inside = (blanket: Blanket, x: number, y: number, r: number) => {
      const [cos, sin] = [Math.cos(blanket.turn), Math.sin(blanket.turn)];
      const [dx, dy] = [x - blanket.x, y - blanket.y];
      return Math.abs(dx * cos + dy * sin) < blanket.halfW + r && Math.abs(-dx * sin + dy * cos) < blanket.halfH + r;
    };

    // ── Who reaches in, and where
    const guests: { x: number; y: number; angle: number; arm: boolean; rand: Rand }[] = [];
    const wall = (index: number, length: number, spot: (t: number) => [number, number, number]) => {
      const steps = Math.max(1, Math.round((length * 2) / 0.95));
      for (let i = 0; i < steps; i++) {
        const own = place(3, index, i);
        const [there, where, arm, lean] = rolls(own, 4);
        if (there > 0.62) continue;
        const [x, y, angle] = spot(((i + 0.25 + where * 0.5) / steps) * 2 * length - length);
        guests.push({ x, y, angle: angle + (lean - 0.5) * 0.7, arm: arm < 0.62, rand: forkRand(own) });
      }
    };
    wall(0, reachX, (t) => [t, -reachY, Math.PI / 2]);
    wall(1, reachX, (t) => [t, reachY, -Math.PI / 2]);
    wall(2, reachY, (t) => [-reachX, t, 0]);
    wall(3, reachY, (t) => [reachX, t, Math.PI]);
    const nearGuest = (x: number, y: number, r: number) =>
      guests.some((guest) => {
        const s = Math.max(0, Math.min(0.26, (x - guest.x) * Math.cos(guest.angle) + (y - guest.y) * Math.sin(guest.angle)));
        return Math.hypot(guest.x + Math.cos(guest.angle) * s - x, guest.y + Math.sin(guest.angle) * s - y) < r + 0.045;
      });

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    const lawn = tossLayout(rand, {
      width,
      height,
      granularity,
      gap: 0.014,
      tiers: [{ radius: 0.095, jitter: 0.1 }, { radius: 0.05, jitter: 0.12, fill: 0.55 }, { radius: 0.014, jitter: 0.35, fill: 0.6 }],
      accept: (ix, iy, ir) => {
        const [x, y, r] = [(ix - width / 2) / unit, (iy - height / 2) / unit, ir / unit];
        return !blankets.some((blanket) => inside(blanket, x, y, r * 0.8)) && !(r > 0.03 && nearGuest(x, y, r));
      },
    });
    for (const item of lawn) {
      if (item.tier === 2 && item.r < 2.2) continue;
      const kind = item.rand();
      const turn = item.rand();
      const upright = item.tier === 0 && kind < 0.36;
      at(ctx, (item.x - width / 2) / unit, (item.y - height / 2) / unit, item.tier === 2 || upright ? 0 : (turn - 0.5) * 2.4, item.r / unit, () => {
        if (item.tier === 2) drawFlower(ctx, item.rand, colors);
        else if (upright) drawSquirrel(ctx, item.rand, colors);
        else if (item.tier === 0 && kind < 0.75) drawKite(ctx, item.rand, colors);
        else if (item.tier === 0) (kind < 0.88 ? ukulele : strawHat)(ctx, item.rand, colors);
        else if (kind < 0.62) drawShoes(ctx, item.rand, colors);
        else if (kind < 0.84) drawBall(ctx, item.rand, colors);
        else strawHat(ctx, item.rand, colors);
      });
    }

    const big = Math.max(2, Math.round(foodMix * BIG.length));
    const medium = Math.max(3, Math.round(foodMix * MEDIUM.length));
    blankets.forEach((blanket, index) => {
      const { halfW, halfH, turn } = blanket;
      const above = blankets.slice(index + 1);
      const [cos, sin] = [Math.cos(turn), Math.sin(turn)];
      at(ctx, blanket.x, blanket.y, turn, 1, () => {
        drawBlanket(ctx, blanket, amount, colors, px);
        const own = blanket.rand;
        const [ants, start] = rolls(own, 2);
        if (ants < 0.55 && px < 0.003) drawAnts(ctx, forkRand(own), blanket, colors);
        const laid: { x: number; y: number; r: number }[] = [];
        const lay = (tier: number, size: number, count: number) => {
          for (let i = 0; i < count; i++) {
            const itemRand = forkRand(own);
            const [roll, spin, grow] = rolls(itemRand, 3);
            const r = size * (0.9 + grow * 0.25);
            for (let attempt = 0; attempt < 14; attempt++) {
              const x = (itemRand() * 2 - 1) * Math.max(0, halfW - r * 1.05 - 0.015);
              const y = (itemRand() * 2 - 1) * Math.max(0, halfH - r * 1.05 - 0.015);
              if (laid.some((other) => Math.hypot(other.x - x, other.y - y) < other.r + r + 0.008)) continue;
              // Not in the corner that may be folded over
              if (x > halfW - 0.2 && y > halfH - 0.2) continue;
              const [wx, wy] = [blanket.x + x * cos - y * sin, blanket.y + x * sin + y * cos];
              if (above.some((other) => inside(other, wx, wy, r)) || nearGuest(wx, wy, r)) continue;
              laid.push({ x, y, r });
              if (r / px < 2.5) break;
              // Every blanket starts its menu at another dish.
              const menu = tier === 0 ? BIG : tier === 1 ? MEDIUM : SMALL;
              const length = tier === 0 ? big : tier === 1 ? medium : SMALL.length;
              const dish = menu[(Math.floor(start * menu.length) + i + Math.floor(roll * length)) % length];
              const free = dish === ukulele || dish === baguette || dish === cutlery;
              at(ctx, x, y, free ? spin * TAU : (spin - 0.5) * 1.8 - (dish === strawberry ? 0 : turn * 0.5), r, () => dish(ctx, itemRand, colors));
              break;
            }
          }
        };
        const room = (halfW * halfH) / 0.1;
        lay(0, 0.105, Math.round((0.6 + foodMix * 1.6) * room));
        lay(1, 0.066, Math.round((0.8 + foodMix * 4.2) * room));
        lay(2, 0.021, Math.round((1.5 + foodMix * 6) * room));
      });
    });

    for (const guest of guests) {
      at(ctx, guest.x, guest.y, guest.angle, 1, () => (guest.arm ? drawArm(ctx, guest.rand, colors) : drawLegs(ctx, guest.rand, colors)));
    }
    ctx.restore();
    ctx.restore();
  },
};
