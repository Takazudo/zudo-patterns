import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getParam, getStaticParamKeys, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, enterVisibleFrame, forkPlaces, forkRand, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'bandWidth', label: 'Band Width', min: 0.75, max: 1.6, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'plants', label: 'Plants', min: 0.35, max: 1, step: 0.05, defaultValue: 0.75 },
  { type: 'slider', key: 'softness', label: 'Softness of the Light', min: 0.15, max: 1, step: 0.05, defaultValue: 0.5 },
  granularityParam({ min: 0.8 }),
];

const TAU = Math.PI * 2;
/** Height of the visible floor. All lengths are in hundredths of a room's height. */
const FLOOR = 17;
/** Distance from one window to the next. */
const BAY = 152;
/** The patch of sun behind each window. */
const LEFT = -64;
const RIGHT = 66;
type Ctx = CanvasRenderingContext2D;

const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);

/** Path text with absolute numbers: M, L, Q, C, Z as in SVG, E x y rx ry [turn] for an ellipse, R x y w h [r] for a box. */
function trace(ctx: Ctx, text: string) {
  for (const [, name, rest] of text.matchAll(/([A-Z])([^A-Z]*)/g)) {
    const n = (rest.match(/-?\d*\.?\d+(?:e-?\d+)?/g) ?? []).map(Number);
    if (name === 'M') ctx.moveTo(n[0], n[1]);
    else if (name === 'L') for (let i = 0; i < n.length; i += 2) ctx.lineTo(n[i], n[i + 1]);
    else if (name === 'Q') for (let i = 0; i < n.length; i += 4) ctx.quadraticCurveTo(n[i], n[i + 1], n[i + 2], n[i + 3]);
    else if (name === 'C') for (let i = 0; i < n.length; i += 6) ctx.bezierCurveTo(n[i], n[i + 1], n[i + 2], n[i + 3], n[i + 4], n[i + 5]);
    else if (name === 'Z') ctx.closePath();
    else if (name === 'R') {
      ctx.moveTo(n[0], n[1]);
      ctx.roundRect(n[0], n[1], n[2], n[3], n[4] ?? 0);
    } else {
      const turn = n[4] ?? 0;
      ctx.moveTo(n[0] + Math.cos(turn) * n[2], n[1] + Math.sin(turn) * n[2]);
      ctx.ellipse(n[0], n[1], n[2], n[3], turn, 0, TAU);
    }
  }
}

// ── Leaves ──────────────────────────────────────────────────────────────────

type Leaf = (ctx: Ctx) => void;

/** All leaves grow from the origin upwards and are about 50 long. */
const palm: Leaf = (ctx) => {
  const spine = (t: number): [number, number] => [t * t * 15, -t * 56];
  ctx.moveTo(-0.9, 0);
  ctx.quadraticCurveTo(1, -30, 15, -56);
  ctx.quadraticCurveTo(3, -30, 0.9, 0);
  ctx.closePath();
  const pairs = 9;
  for (let i = 0; i < pairs; i++) {
    const t = 0.16 + (i / pairs) * 0.82;
    const [x, y] = spine(t);
    const long = 25 * Math.sin(Math.PI * mix(0.2, 0.93, i / pairs)) + 3;
    for (const side of [-1, 1]) {
      const heading = -Math.PI / 2 + t * 0.5 + side * mix(1.25, 0.5, t);
      const [cos, sin] = [Math.cos(heading), Math.sin(heading)];
      const at = (along: number, across: number): [number, number] => [x + cos * along - sin * across, y + sin * along + cos * across + (along / long) ** 2 * 3.4];
      ctx.moveTo(x, y);
      ctx.quadraticCurveTo(...at(long * 0.4, -4.2), ...at(long, 0));
      ctx.quadraticCurveTo(...at(long * 0.4, 3.4), x, y + 1);
      ctx.closePath();
    }
  }
};

const monstera: Leaf = (ctx) => {
  ctx.moveTo(-0.8, 4);
  ctx.lineTo(-0.5, -46);
  ctx.lineTo(0.5, -46);
  ctx.lineTo(0.8, 4);
  ctx.closePath();
  // Fingers from the midrib to the rim, with slits between them.
  const width = (t: number) => 24 * Math.pow(Math.sin(Math.PI * Math.min(1, 0.2 + t * 0.8)), 0.8);
  const fingers = [[-0.12, 0.12], [0.15, 0.33], [0.36, 0.52], [0.55, 0.7], [0.73, 1.02]];
  for (const side of [-1, 1]) {
    fingers.forEach(([from, to], i) => {
      const y = (t: number) => -4 - t * 46;
      const droop = mix(5, -9, i / 4);
      ctx.moveTo(0, y(from + 0.1));
      ctx.quadraticCurveTo(side * width(from) * 0.5, y(from + 0.03) + droop * 0.2, side * width(from), y(from) + droop);
      ctx.quadraticCurveTo(side * width((from + to) / 2) * 1.14, y((from + to) / 2) + droop, side * width(to) * (i === 4 ? 0 : 0.98), y(to) + (i === 4 ? 0 : droop));
      ctx.quadraticCurveTo(side * width(to) * 0.45, y(to) + droop * 0.2, 0, y(to + 0.06));
      ctx.closePath();
    });
  }
};

const branch: Leaf = (ctx) => {
  ctx.moveTo(-0.7, 0);
  ctx.quadraticCurveTo(-6, -30, 4, -58);
  ctx.quadraticCurveTo(-4, -30, 0.7, 0);
  ctx.closePath();
  for (let i = 0; i < 9; i++) {
    const t = 0.16 + i * 0.095;
    const x = 2 * t * (1 - t) * -5.4 + t * t * 4;
    const y = -58 * t;
    const side = i % 2 ? 1 : -1;
    const turn = -Math.PI / 2 + side * mix(1.05, 0.5, t);
    const long = mix(9.5, 6, t);
    trace(ctx, `E${(x + Math.cos(turn) * long * 1.1).toFixed(2)} ${(y + Math.sin(turn) * long * 1.1).toFixed(2)} ${long} ${mix(4.6, 3, t).toFixed(2)} ${turn.toFixed(3)}`);
  }
};

const blades: Leaf = (ctx) => {
  for (const [lean, long, wide] of [[-15, 40, 5], [-7, 55, 5.4], [1, 47, 5.6], [10, 58, 5.2], [19, 37, 4.6]]) {
    const foot = lean * 0.35;
    ctx.moveTo(foot - wide * 0.45, 2);
    ctx.bezierCurveTo(foot - wide, -long * 0.4, lean - wide * 0.9, -long * 0.7, lean, -long);
    ctx.bezierCurveTo(lean + wide * 0.5, -long * 0.6, foot + wide, -long * 0.35, foot + wide * 0.45, 2);
    ctx.closePath();
  }
};

const LEAVES: Leaf[] = [palm, monstera, branch, blades];

// ── The room ────────────────────────────────────────────────────────────────

interface Look {
  wall: string;
  floor: string;
  seat: string;
  wood: string;
  leaf: string;
  pot: string;
  accent: string;
  pale: string;
  ink: string;
  /** Any colour out of the sun, and in it */
  shade: (color: string) => string;
  sun: (color: string) => string;
}

interface Light {
  /** How far the light falls for each step to the side */
  slope: number;
  pitch: number;
  /** Share of a slat's distance that lets light through */
  open: number;
  /** Upper and lower end of the lit slats, measured at x = 0 */
  from: number;
  to: number;
}

interface Bend {
  /** Bands arch over round things: height of the arch, its middle and half its width */
  arch?: number;
  at?: number;
  half?: number;
  /** Moves the bands down, for a face that stands closer to the window */
  drop?: number;
  slope?: number;
}

/** Draws things that stand in the light. Every part shows its own stretch of the bands. */
class Stage {
  constructor(
    readonly ctx: Ctx,
    readonly look: Look,
    readonly light: Light,
    /** Where the thing stands in its bay, and how far it is from the wall */
    readonly x: number,
    readonly depth: number,
    /** Paint everything in one colour, for the shadow on the wall */
    readonly silhouette: string | null,
    readonly scale: number,
    readonly hair: number,
  ) {}

  part(color: string, path: string | (() => void), bend: Bend = {}) {
    const { ctx, look, light } = this;
    const outline = () => {
      ctx.beginPath();
      if (typeof path === 'string') trace(ctx, path);
      else path();
    };
    outline();
    if (this.silhouette) {
      ctx.fillStyle = this.silhouette;
      ctx.fill();
      return;
    }
    ctx.fillStyle = look.shade(color);
    ctx.fill();
    ctx.save();
    outline();
    ctx.clip();
    const { arch = 0, at = 0, half = 20, drop = 0, slope = light.slope } = bend;
    const { scale } = this;
    const ground = -FLOOR + this.depth;
    const shift = this.depth * (1 + 0.3 * light.slope) + drop;
    const [x0, x1] = [Math.max((LEFT - this.x) / scale, -60), Math.min((RIGHT - this.x) / scale, 60)];
    const steps = arch ? 12 : 1;
    const y = (c: number, x: number) => {
      const lift = arch ? arch * Math.sqrt(Math.max(0, 1 - ((x - at) / half) ** 2)) : 0;
      return (c + shift + light.slope * this.x - ground) / scale + slope * x - lift;
    };
    ctx.fillStyle = look.sun(color);
    ctx.beginPath();
    for (let c = light.from; c < light.to; c += light.pitch) {
      for (let i = 0; i <= steps; i++) ctx.lineTo(mix(x0, x1, i / steps), y(c, mix(x0, x1, i / steps)));
      for (let i = steps; i >= 0; i--) ctx.lineTo(mix(x0, x1, i / steps), y(c + light.pitch * light.open, mix(x0, x1, i / steps)));
      ctx.closePath();
      ctx.moveTo(x0, y(c + light.pitch, x0));
    }
    if (x1 > x0) ctx.fill();
    ctx.restore();
  }

  /** Thin detail without bands */
  line(color: string, width: number, path: string) {
    if (this.silhouette) return;
    const { ctx } = this;
    ctx.strokeStyle = color;
    ctx.lineWidth = Math.max(width, this.hair / this.scale);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    trace(ctx, path);
    ctx.stroke();
  }

  /** A bar that also shows in the shadow */
  bar(color: string, width: number, path: string) {
    const { ctx } = this;
    ctx.strokeStyle = this.silhouette ?? lerpColor(this.look.shade(color), this.look.sun(color), 0.35);
    ctx.lineWidth = Math.max(width, this.hair / this.scale);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    trace(ctx, path);
    ctx.stroke();
  }

  within(x: number, y: number, scale: number, turn: number, draw: () => void) {
    this.ctx.save();
    this.ctx.translate(x, y);
    this.ctx.rotate(turn);
    this.ctx.scale(scale, scale);
    draw();
    this.ctx.restore();
  }
}

type Thing = (stage: Stage, rand: Rand) => void;

const cat = (stage: Stage, coat: string, x: number, y: number, flip: number) => {
  const { look, ctx } = stage;
  const mark = contrastingColor(coat, [look.ink, look.pale], 2.4);
  const bend = { arch: 9, at: 1, half: 19, drop: y };
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(flip, 1);
  stage.part(coat, 'M-12 1C-21 -4 -14 -17 4 -17C16 -16.4 23 -8 17 0C10 1.6 -4 1.6 -12 1Z', bend);
  stage.line(look.shade(mark), 0.8, 'M6 -1C2 -10 11 -14 16 -8');
  stage.line(look.shade(mark), 1, 'M3 -16.4L2 -12.6M8 -16L7.4 -12.4M12.6 -14L11.4 -11');
  stage.part(coat, 'M19 -5C24 2 10 4.4 -2 2.6C-6 2 -5 -2.4 -1 -2C6 -1 14 -1 15 -5Z', { ...bend, arch: 4 });
  stage.line(look.shade(lerpColor(coat, look.ink, 0.5)), 1.6, 'M-3 -3C-0.6 -5 0 -9 -2 -12L-1.6 -17.6L-7.4 -14.4');
  stage.part(coat, 'M-18 -3C-21 -8 -19 -11.4 -17.6 -12.6L-18 -18L-13 -14.4C-11 -15 -9 -15 -7.4 -14.4L-2.6 -17.6L-3 -12C-1 -9 -1.6 -5 -4 -3C-8 0 -14 0 -18 -3Z', { arch: 6, at: -11, half: 9, drop: y + 2 });
  stage.line(look.shade(mark), 0.8, 'M-15.6 -7.4Q-14 -5.8 -12.4 -7.4M-8.6 -7.4Q-7 -5.8 -5.4 -7.4M-10.6 -4.8L-10.4 -4.2L-10 -4.8');
  ctx.restore();
};

const armchair: Thing = (stage, rand) => {
  const { look } = stage;
  const [there, side, coatRoll] = rolls(rand, 3);
  const fabric = look.seat;
  stage.part(look.wood, 'M-25 -8L-20 -8L-22 0L-24 0ZM25 -8L20 -8L22 0L24 0Z');
  stage.part(fabric, 'M-21 -12C-26 -38 -22 -57 0 -57C22 -57 26 -38 21 -12Z', { drop: -5 });
  stage.line(look.shade(lerpColor(fabric, look.ink, 0.35)), 0.7, 'M-7 -54Q-9 -40 -8 -26M7 -54Q9 -40 8 -26');
  stage.part(lerpColor(fabric, look.ink, 0.12), 'R-21 -17 42 10 2', { drop: 7 });
  stage.part(lerpColor(fabric, look.pale, 0.1), 'R-20 -27 40 11 4.5', { drop: 6 });
  stage.part(fabric, 'M-30 -31C-30 -38 -18 -38 -18 -31L-18 -7L-28 -7Z', { drop: 9, arch: 2, at: -24, half: 6 });
  stage.part(fabric, 'M30 -31C30 -38 18 -38 18 -31L18 -7L28 -7Z', { drop: 9, arch: 2, at: 24, half: 6 });
  const coat = contrastingColor(fabric, coatRoll < 0.5 ? [look.pale, look.ink, look.accent] : [look.ink, look.accent, look.pale], 2);
  if (there < 0.8) cat(stage, coat, 0, -26, side < 0.5 ? 1 : -1);
  else stage.within(-3, -36, 1, 0.12, () => stage.part(look.accent, 'M-10 -9Q0 -7 10 -9Q8 0 10 9Q0 7 -10 9Q-8 0 -10 -9Z', { arch: 2, half: 11 }));
};

const spindleChair: Thing = (stage, rand) => {
  const { look } = stage;
  const [there, side, coatRoll] = rolls(rand, 3);
  const wood = look.seat;
  stage.bar(wood, 2, 'M-15 -28L-19 -1M15 -28L19 -1');
  stage.bar(wood, 1.7, 'M-10 -28L-11 -5M10 -28L11 -5M-17 -11L17 -11');
  for (const x of [-10, -5, 0, 5, 10]) stage.bar(wood, 1.3, `M${x} -30L${x * 1.25} -63`);
  stage.bar(wood, 2.1, 'M-15 -30L-18.4 -64M15 -30L18.4 -64');
  stage.part(wood, 'M-21 -66Q0 -76 21 -66L20 -59Q0 -68 -20 -59Z', { arch: 1.5, half: 24 });
  stage.part(wood, 'M-20 -33Q0 -36 20 -33L21 -28Q0 -25 -21 -28Z', { drop: 7 });
  stage.part(look.accent, 'M-17 -37Q0 -40 17 -37Q20 -34 17 -31.6Q0 -30 -17 -31.6Q-20 -34 -17 -37Z', { drop: 5 });
  const coat = contrastingColor(look.wall, coatRoll < 0.5 ? [look.pale, look.ink] : [look.ink, look.pale], 2);
  if (there < 0.75) cat(stage, coat, 0, -35, side < 0.5 ? 1 : -1);
};

const cushionCat: Thing = (stage, rand) => {
  const { look } = stage;
  const [side, coatRoll] = rolls(rand, 2);
  stage.part(look.accent, 'M-25 -6C-28 -12 -14 -12 0 -12C14 -12 28 -12 25 -6C28 1 14 0 0 0C-14 0 -28 1 -25 -6Z', { arch: 4, half: 27 });
  cat(stage, contrastingColor(look.accent, coatRoll < 0.5 ? [look.pale, look.ink] : [look.ink, look.pale], 2), 0, -8, side < 0.5 ? 1 : -1);
};

const sprig = (stage: Stage, color: string, kind: number, x: number, y: number, scale: number, turn: number) => {
  stage.within(x, y, scale, turn, () => stage.part(color, () => LEAVES[kind](stage.ctx), { slope: stage.light.slope * 0.6 }));
};

const sideTable: Thing = (stage, rand) => {
  const { look } = stage;
  const [shape, bunch, tint, extra, lean] = rolls(rand, 5);
  stage.bar(look.wood, 1.9, 'M0 -34L0 -8M0 -9L-11 -0.6M0 -9L11 -0.6M0 -9L1 0.8');
  const vase = contrastingColor(look.wall, [tint < 0.5 ? look.pot : look.accent, look.pale, look.ink], 1.6);
  const x = extra < 0.6 ? -4 : 0;
  const neck = shape < 0.34 ? -59 : shape < 0.67 ? -57 : -60;
  const green = look.leaf;
  if (bunch < 0.4) for (const [i, turn] of [-0.6, -0.12, 0.4].entries()) sprig(stage, i % 2 ? green : lerpColor(green, look.ink, 0.14), 2, x, neck + 3, i % 2 ? 0.64 : 0.54, turn + lean * 0.12);
  else if (bunch < 0.7) for (const [i, turn] of [-0.62, 0.02, 0.62].entries()) sprig(stage, green, i === 1 ? 0 : 2, x, neck + 3, i === 1 ? 0.62 : 0.5, turn);
  else {
    for (const [tx, ty] of [[-9, -24], [-2, -31], [6, -27], [12, -19]]) {
      stage.bar(green, 0.9, `M${x} ${neck + 3}Q${x + tx * 0.3} ${neck + ty * 0.6} ${x + tx} ${neck + ty}`);
      stage.part(look.accent, `M${x + tx - 4} ${neck + ty - 6}L${x + tx - 1.6} ${neck + ty - 3.4}L${x + tx} ${neck + ty - 7}L${x + tx + 1.6} ${neck + ty - 3.4}L${x + tx + 4} ${neck + ty - 6}C${x + tx + 5} ${neck + ty + 3} ${x + tx - 5} ${neck + ty + 3} ${x + tx - 4} ${neck + ty - 6}Z`);
    }
  }
  const round = { arch: 2.6, at: x, half: 10 };
  if (shape < 0.34) stage.part(vase, `M${x - 3.4} -59L${x + 3.4} -59L${x + 3} -53C${x + 12} -48 ${x + 9} -36 ${x + 5} -36L${x - 5} -36C${x - 9} -36 ${x - 12} -48 ${x - 3} -53Z`, round);
  else if (shape < 0.67) stage.part(vase, `M${x - 5.5} -57L${x + 5.5} -57L${x + 7.5} -36L${x - 7.5} -36Z`, round);
  else stage.part(vase, `M${x - 2.4} -60L${x + 2.4} -60L${x + 2.2} -50C${x + 5} -47 ${x + 7} -43 ${x + 6} -36L${x - 6} -36C${x - 7} -43 ${x - 5} -47 ${x - 2.2} -50Z`, round);
  if (extra < 0.6) stage.part(look.pale, 'M5 -41L14 -41C14 -37 12 -36 9.5 -36C7 -36 5 -37 5 -41Z', { arch: 1, at: 9, half: 5 });
  stage.part(look.wood, 'E0 -34.4 17 2.4', { drop: 4 });
};

const floorPlant: Thing = (stage, rand) => {
  const { look } = stage;
  const [kind, tint, lean] = rolls(rand, 3);
  const pot = tint < 0.5 ? look.pot : look.accent;
  if (kind < 0.36) {
    for (const [i, turn] of [-0.95, 0.9, -0.42, 0.44, 0].entries()) {
      const long = [22, 24, 34, 31, 44][i];
      const [x, y] = [Math.sin(turn) * long, -20 - Math.cos(turn) * long];
      stage.bar(look.leaf, 0.9, `M0 -18Q${x * 0.3} ${y * 0.7} ${x} ${y}`);
      sprig(stage, i % 2 ? look.leaf : lerpColor(look.leaf, look.ink, 0.16), 1, x, y, 0.52, turn * 1.25);
    }
  } else if (kind < 0.68) for (const [i, turn] of [-1.2, 0.95, -0.62, 0.3].entries()) sprig(stage, lerpColor(look.leaf, look.ink, [0.4, 0.3, 0.12, 0][i]), 0, 0, -18, i < 2 ? 0.8 : 0.9, turn + lean * 0.1);
  else sprig(stage, look.leaf, 3, 0, -17, 0.98, 0);
  stage.part(pot, 'M-12 -20L12 -20L9.4 0L-9.4 0Z', { arch: 2.4, half: 12.4 });
  stage.part(lerpColor(pot, look.ink, 0.14), 'R-13 -22.6 26 5 1', { arch: 2.4, half: 13.4, drop: 2 });
};

const lamp: Thing = (stage, rand) => {
  const { look } = stage;
  const [tint] = rolls(rand, 1);
  stage.bar(look.wood, 1.5, 'M0 -60L0 -2');
  stage.part(look.wood, 'E0 -1.4 9 2');
  stage.part(tint < 0.5 ? look.pale : look.accent, 'M-8 -78L8 -78L14 -57Q0 -53 -14 -57Z', { arch: 3, half: 15 });
};

const bookStool: Thing = (stage, rand) => {
  const { look } = stage;
  const heights = rolls(rand, 4);
  stage.bar(look.wood, 2, 'M-10 -20L-13 0M10 -20L13 0M-11.5 -9L11.5 -9');
  stage.part(look.wood, 'R-14 -23 28 4.4 1.6');
  let y = -23;
  [look.accent, look.pale, look.leaf, look.pot].forEach((color, i) => {
    const w = 11 - i * 1.2 + heights[i] * 2;
    const h = 3 + heights[(i + 1) % 4] * 2;
    y -= h;
    stage.part(color, `R${-w + (heights[i] - 0.5) * 3} ${y} ${w * 2} ${h - 0.4} 0.5`);
  });
};

/** Hangs flat on the wall, `height` below its foot (so above it, as up is negative). */
function picture(stage: Stage, rand: Rand, height: number) {
  const { look } = stage;
  const [kind, wide] = rolls(rand, 2);
  const [w, h] = wide < 0.5 ? [25, 32] : [34, 25];
  stage.part(look.wood, `R${-w / 2} ${-h / 2} ${w} ${h}`, { drop: -height + 1.6 });
  stage.part(look.pale, `R${-w / 2 + 2} ${-h / 2 + 2} ${w - 4} ${h - 4}`, { drop: -height + 1 });
  if (kind < 0.34) {
    stage.part(look.accent, 'E3 -4 5 5', { drop: -height + 1 });
    stage.part(look.seat, `M${-w / 2 + 4} ${h / 2 - 4}Q-3 -5 ${w / 2 - 4} ${h / 2 - 4}Z`, { drop: -height + 1 });
  } else if (kind < 0.67) {
    stage.within(0, h / 2 - 5, 0.4, 0, () => stage.part(look.leaf, () => branch(stage.ctx), { drop: -height + 1 }));
  } else {
    stage.part(look.seat, 'M-7 6A0 0L-7 -2C-7 -10 7 -10 7 -2L7 6Z', { drop: -height + 1 });
    stage.part(look.accent, 'E0 -1 3.4 3.4', { drop: -height + 1 });
  }
}

const HEROES: Thing[] = [armchair, armchair, spindleChair];
const SIDES: Thing[] = [floorPlant, lamp, bookStool, floorPlant, cushionCat];

// scheme-mode: semantic — one strong palette colour for the wall, the darkest and lightest for shade and sun, the rest for things
export const sunThroughBlinds: PatternGenerator = {
  name: 'sun-through-blinds',
  displayName: 'Sun Through Blinds',
  description:
    'Low sun falls through window blinds onto a coloured wall. Slanted bright bands and soft leaf shadows bend over an armchair, a vase, potted plants and a sleeping cat in a quiet afternoon room.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const bandWidth = getParam(options, paramDefs, 'bandWidth');
    const plants = getParam(options, paramDefs, 'plants');
    const softness = getParam(options, paramDefs, 'softness');
    const granularity = getParam(options, paramDefs, 'granularity');
    const place = forkPlaces(rand);
    const [wallRoll, seatRoll, slopeRoll, mirrorRoll, slideRoll, liftRoll, floorRoll] = rolls(rand, 7);

    // ── Colours ──
    const byLight = [bg, ...fgColors].sort((p, q) => contrastRatio(q, '#000000') - contrastRatio(p, '#000000'));
    const [pale, ink] = [byLight[0], byLight[byLight.length - 1]];
    const found = [...new Set(withoutColor(withoutColor(byLight, ink), pale))].filter((color) => contrastRatio(color, pale) >= 1.3);
    const colors = found.length > 1 ? found : [...found, ...[0.42, 0.6, 0.26].map((t) => lerpColor(ink, pale, t))];
    // Sun and shade have to stay apart on the wall, so its colour is neither very light nor very dark.
    const strong = colors.filter((color) => contrastRatio(color, pale) >= 1.7 && contrastRatio(color, ink) >= 1.5);
    const wall = pick(strong.length > 0 ? strong : colors, wallRoll);
    const others = withoutColor(colors, wall);
    const seat = contrastingColor(wall, [pick(others, seatRoll), ...others, pale], 1.35);
    const poor = found.length < 2;
    const night = lerpColor(ink, wall, poor ? 0 : 0.18);
    const look: Look = {
      wall,
      floor: lerpColor(nearestHue(colors, 32), floorRoll < 0.5 ? ink : wall, 0.28),
      seat,
      wood: lerpColor(nearestHue(colors, 28), ink, 0.45),
      leaf: nearestHue(colors, 140),
      pot: contrastingColor(wall, [nearestHue(withoutColor(others, seat), 14), pale], 1.4),
      accent: contrastingColor(seat, [nearestHue(withoutColor(others, seat), 45), ...others, pale], 1.5),
      pale,
      ink,
      shade: (color) => lerpColor(color, night, poor ? 0.66 : 0.56),
      sun: (color) => lerpColor(color, pale, color === pale ? 0 : poor ? 0.5 : 0.34),
    };
    const wallShade = look.shade(wall);
    const brightEnough = [0.46, 0.56, 0.66, 0.76, 0.86].map((t) => lerpColor(wall, pale, t));
    const wallSun = brightEnough.find((color) => contrastRatio(color, wallShade) >= (poor ? 6 : 4)) ?? brightEnough[4];
    const floorShade = lerpColor(look.shade(look.floor), night, 0.2);
    const floorSun = lerpColor(look.floor, pale, 0.42);

    // ── Rooms ──
    const { width, height } = enterVisibleFrame(ctx, options);
    const unit = Math.min(width, height) / granularity / 100;
    const storeys = Math.max(1, Math.round(height / (unit * 100)));
    const roomHeight = height / storeys / unit;
    const hair = 1 / unit;
    const slope = mix(0.3, 0.46, slopeRoll);
    const pitch = Math.max(8.6 * bandWidth, 4.6 / unit);
    const open = 0.66;
    const bays = Math.ceil(width / unit / 2 / BAY) + 1;
    const blur = softness * 1.5;

    for (let storey = 0; storey < storeys; storey++) {
      const row = storey - Math.floor(storeys / 2);
      ctx.save();
      ctx.beginPath();
      ctx.rect(0, (height * storey) / storeys, width, height / storeys + 1);
      ctx.clip();
      ctx.translate(width / 2, (height * (storey + 1)) / storeys);
      ctx.scale(mirrorRoll < 0.5 ? unit : -unit, unit);
      const half = width / unit / 2;
      const wallFoot = -FLOOR;
      ctx.fillStyle = wallShade;
      ctx.fillRect(-half, -roomHeight - 1, half * 2, roomHeight + 1);
      ctx.fillStyle = floorShade;
      ctx.fillRect(-half, wallFoot, half * 2, FLOOR + 1);

      for (let bay = -bays; bay <= bays; bay++) {
        const own = place(bay, row);
        const things = forkRand(own);
        const leaves = forkRand(own);
        const [side, heroRoll, sideRoll, wobble, hang, tableRoll, spot] = rolls(own, 7);
        const x0 = bay * BAY + (slideRoll - 0.5) * 84 + (row % 2 ? BAY / 2 : 0);
        if (x0 - BAY > half || x0 + BAY < -half) continue;
        ctx.save();
        ctx.translate(x0, 0);
        const from = -roomHeight - 8 - slope * RIGHT * 0.6 - liftRoll * pitch;
        const light: Light = { slope, pitch, open, from, to: -FLOOR - 9 - slope * LEFT };
        // Slats that let light through, seen across the bands
        const rail = mix(from, light.to, 0.52);

        // ── Sun on the wall ──
        ctx.save();
        ctx.beginPath();
        ctx.rect(LEFT, -roomHeight - 1, RIGHT - LEFT, roomHeight - FLOOR + 1);
        ctx.clip();
        const strips = 9;
        const square = 1 + slope * slope;
        for (let i = 0; i < strips; i++) {
          const [xa, xb] = [mix(LEFT, RIGHT, i / strips), mix(LEFT, RIGHT, (i + 1) / strips)];
          const edge = Math.min(0.24, (softness * mix(0.05, 0.42, (i + 0.5) / strips)) / bandWidth);
          const span = light.to - from;
          const gradient = ctx.createLinearGradient(0, from, (-slope * span) / square, from + span / square);
          const stop = (c: number, color: string) => gradient.addColorStop(Math.max(0, Math.min(1, (c - from) / span)), color);
          for (let c = from; c < light.to - pitch * 0.5; c += pitch) {
            if (Math.abs(c + pitch * 0.3 - rail) < pitch * 0.5) continue;
            stop(c, wallShade);
            stop(c + pitch * edge, wallSun);
            stop(c + pitch * (open - edge), wallSun);
            stop(c + pitch * open, wallShade);
          }
          ctx.fillStyle = gradient;
          ctx.fillRect(i ? xa : xa + 0.8, -roomHeight - 1, xb - xa + (i === strips - 1 ? -1.6 : i ? 0.3 : -0.5), roomHeight + 1);
        }
        // Ends of the window, the post in its middle and the cords of the blind
        const upright = (x: number, w: number, strength: number, soft: number) => {
          const gradient = ctx.createLinearGradient(x - w / 2 - soft, 0, x + w / 2 + soft, 0);
          const inner = soft / (w + soft * 2);
          gradient.addColorStop(0, withAlpha(wallShade, 0));
          gradient.addColorStop(inner, withAlpha(wallShade, strength));
          gradient.addColorStop(1 - inner, withAlpha(wallShade, strength));
          gradient.addColorStop(1, withAlpha(wallShade, 0));
          ctx.fillStyle = gradient;
          ctx.fillRect(x - w / 2 - soft, -roomHeight - 1, w + soft * 2, roomHeight + 1);
        };
        upright(LEFT, 1.6, 1, 0.3 + blur * 0.4);
        upright(RIGHT, 4, 1, 0.6 + blur * 1.8);
        const post = mix(LEFT, RIGHT, 0.5);
        upright(post, 5, 1, 0.4 + blur);
        for (const [i, t] of [0.13, 0.37, 0.63, 0.87].entries()) upright(mix(LEFT, RIGHT, t), Math.max(0.7, hair), 0.75, 0.2 + blur * 0.12 * (i + 1));

        // ── Shadows of plants on the sill ──
        const spots = [
          [RIGHT - 4, from + 14, -2.5, 1.05],
          [LEFT + 14, light.to + 6, 0.12, 0.95],
          [post + 12, light.to + 2, -0.1, 0.72],
          [LEFT + 6, from + 16, 2.5, 0.8],
          [RIGHT - 18, light.to + 6, -0.14, 0.86],
        ];
        spots.forEach(([lx, c, turn, size], i) => {
          const [kind, lean, grow, there] = rolls(leaves, 4);
          if (there * 0.3 + (i / spots.length) * 0.85 > plants) return;
          const hanging = Math.abs(turn) > 1;
          const leaf = LEAVES[Math.floor((hanging ? kind * 0.74 : kind) * LEAVES.length)];
          const reach = (lx - LEFT) / (RIGHT - LEFT);
          const soft = blur * mix(0.35, 1.5, reach);
          const layers = 7;
          ctx.fillStyle = withAlpha(wallShade, 0.42);
          for (let layer = 0; layer < layers; layer++) {
            const angle = (layer / (layers - 1)) * TAU;
            const r = layer === layers - 1 ? 0 : soft;
            ctx.save();
            ctx.transform(1, slope, 0, 1, lx + Math.cos(angle) * r, c + slope * lx + Math.sin(angle) * r);
            ctx.rotate(turn + (lean - 0.5) * 0.5);
            const scale = size * mix(0.9, 1.25, grow);
            ctx.scale(scale, scale);
            ctx.beginPath();
            leaf(ctx);
            ctx.fill();
            ctx.restore();
          }
        });
        ctx.restore();

        // ── Sun on the floor. The bands turn towards the window's own wall. ──
        ctx.save();
        ctx.beginPath();
        for (const [px, py] of [[LEFT, wallFoot], [RIGHT, wallFoot], [RIGHT - 15, 1], [LEFT - 15, 1]]) ctx.lineTo(px, py);
        ctx.clip();
        ctx.fillStyle = floorSun;
        ctx.beginPath();
        for (let c = from; c < light.to - pitch * 0.5; c += pitch) {
          if (Math.abs(c + pitch * 0.3 - rail) < pitch * 0.5) continue;
          const [xa, xb] = [(wallFoot - c - pitch * open) / slope, (wallFoot - c) / slope];
          if (xb < LEFT - 20 || xa > RIGHT + 20) continue;
          ctx.moveTo(xa, wallFoot);
          ctx.lineTo(xb, wallFoot);
          ctx.lineTo(xb - 6, 1);
          ctx.lineTo(xa - 6, 1);
          ctx.closePath();
        }
        ctx.fill();
        ctx.restore();

        // ── What stands and hangs in the room ──
        const way = side < 0.5 ? -1 : 1;
        const standing = [
          { thing: sideTable, x: way * (46 + tableRoll * 5), depth: 6, size: 0.84, foot: 9 },
          { thing: pick(SIDES, sideRoll), x: way * -(47 + spot * 5), depth: 7, size: 0.86, foot: 9 },
          { thing: pick(HEROES, heroRoll), x: way * (wobble - 0.7) * 10, depth: 11, size: 0.84, foot: 20 },
        ].map((item) => ({ ...item, seed: Math.floor(things() * 4294967296) }));
        const draw = ({ thing, x, depth, size, seed }: (typeof standing)[number], silhouette: string | null, dx = 0, dy = 0) => {
          ctx.save();
          ctx.translate(x + dx, wallFoot + depth + dy);
          ctx.scale(size, size);
          thing(new Stage(ctx, look, light, x, depth, silhouette, size, hair), place(seed));
          ctx.restore();
        };
        // A shadow lies on the floor first and then climbs the wall.
        ctx.fillStyle = floorShade;
        for (const { x, depth, foot } of standing) {
          ctx.beginPath();
          for (const [px, py] of [[x - foot, wallFoot + depth], [x + foot, wallFoot + depth], [x + foot + depth * 0.9, wallFoot], [x - foot + depth * 0.9, wallFoot]]) ctx.lineTo(px, py);
          ctx.fill();
        }
        ctx.save();
        ctx.beginPath();
        ctx.rect(LEFT, -roomHeight - 1, RIGHT - LEFT - 1, roomHeight - FLOOR + 1);
        ctx.clip();
        for (const item of standing) draw(item, wallShade, item.depth * 0.9, -item.depth * 0.42);
        ctx.restore();

        const board = new Stage(ctx, look, light, 0, 0, null, 1, hair);
        ctx.save();
        ctx.translate(0, wallFoot);
        board.part(lerpColor(wall, pale, 0.18), `R${-BAY / 2 - 1} -5 ${BAY + 2} 5`, { drop: 2.4 });
        ctx.restore();

        const hookX = way * -41 + (hang - 0.5) * 6;
        const hookY = Math.min((wallFoot - roomHeight) / 2 - 6, wallFoot - 60);
        ctx.save();
        ctx.translate(hookX, hookY);
        ctx.fillStyle = wallShade;
        ctx.fillRect(-13, -12, 31, 31);
        picture(new Stage(ctx, look, light, hookX, 0, null, 1, hair), forkRand(things), hookY - wallFoot);
        ctx.restore();
        for (const item of standing) draw(item, null);
        ctx.restore();
      }
      if (storey > 0) {
        ctx.fillStyle = lerpColor(floorShade, night, 0.6);
        ctx.fillRect(-half, -roomHeight - 1, half * 2, 3);
      }
      ctx.restore();
    }
    ctx.restore();
  },
};
