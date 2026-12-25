import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getParam, getStaticParamKeys, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, hasWarmth, nearestHue, pictureTest, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'frameSize', label: 'Frame Size', min: 0.8, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'depthSteps', label: 'Depth Steps', min: 3, max: 8, step: 1, defaultValue: 6 },
  { type: 'slider', key: 'tilt', label: 'Tilt per Step', min: 2, max: 14, step: 0.5, defaultValue: 7 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
/** One large picture with its small neighbours takes this much wall, in shares of the canvas's short side. */
const CELL_X = 1.34;
const CELL_Y = 0.87;
/** The room inside a frame is 1 unit high and this much wide. */
const WIDE = 1.36;
/** Each picture is this much smaller than the one it hangs in. */
const SHRINK = 0.56;
/** Where the next frame hangs in the room. */
const INNER = { x: -0.03, y: -0.105 };
const FLOOR = 0.25;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];

const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);

interface Look {
  bg: string;
  ink: string;
  pale: string;
  gold: string;
  goldLight: string;
  goldDark: string;
  goldDeep: string;
  sky: string;
  leaf: string;
  sun: string;
  walls: string[];
  brights: string[];
  skins: string[];
}

// ── Shapes ──────────────────────────────────────────────────────────────────

function rect(ctx: Ctx, color: string, x: number, y: number, w: number, h: number, r = 0) {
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

function poly(ctx: Ctx, color: string, points: readonly Dot[]) {
  ctx.fillStyle = color;
  ctx.beginPath();
  for (const point of points) ctx.lineTo(...point);
  ctx.closePath();
  ctx.fill();
}

function line(ctx: Ctx, color: string, width: number, points: readonly Dot[]) {
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.beginPath();
  for (const point of points) ctx.lineTo(...point);
  ctx.stroke();
}

/** Closed shape from a start point and cubic curves. */
function curve(ctx: Ctx, color: string, start: Dot, curves: readonly (readonly [number, number, number, number, number, number])[]) {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(...start);
  for (const part of curves) ctx.bezierCurveTo(...part);
  ctx.closePath();
  ctx.fill();
}

// ── The frame ───────────────────────────────────────────────────────────────

/** One mitred ring of the moulding. The light comes from the upper left. */
function ring(ctx: Ctx, w: number, h: number, outer: number, inner: number, tones: readonly [string, string, string, string]) {
  const [x0, y0, x1, y1] = [w / 2 + outer, h / 2 + outer, w / 2 + inner, h / 2 + inner];
  poly(ctx, tones[0], [[-x0, -y0], [x0, -y0], [x1, -y1], [-x1, -y1]]);
  poly(ctx, tones[1], [[-x0, -y0], [-x1, -y1], [-x1, y1], [-x0, y0]]);
  poly(ctx, tones[2], [[x0, -y0], [x0, y0], [x1, y1], [x1, -y1]]);
  poly(ctx, tones[3], [[-x0, y0], [-x1, y1], [x1, y1], [x0, y0]]);
}

/** A leaf scroll for the corner at the lower right of its own axes. */
function corner(ctx: Ctx, look: Look, s: number) {
  for (const [paint, grow] of [[look.goldDeep, 1.13], [look.gold, 1]] as const) {
    ctx.fillStyle = paint;
    for (const swap of [1, -1]) {
      ctx.save();
      if (swap < 0) ctx.transform(0, 1, 1, 0, 0, 0);
      ctx.scale(s, s);
      ctx.beginPath();
      ctx.moveTo(-0.5 * grow, 0.52 * grow);
      ctx.bezierCurveTo(-0.1, 0.62 * grow, 0.6, 0.62 * grow, 1.5 * grow, 0.34 * grow);
      ctx.bezierCurveTo(1.95 * grow, 0.2 * grow, 2.1 * grow, -0.2 * grow, 1.72 * grow, -0.28 * grow);
      ctx.bezierCurveTo(1.44, -0.3 * grow, 1.4, 0.05, 1.64, 0.04);
      ctx.bezierCurveTo(1.2, 0.3, 0.9, -0.05 * grow, 0.86, -0.32 * grow);
      ctx.bezierCurveTo(0.6, -0.34 * grow, 0.3, -0.5 * grow, -0.2, -0.4);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    }
    disc(ctx, paint, 0, 0, 0.78 * s * grow);
  }
  // Shell
  const ribs = 7;
  for (let i = 0; i < ribs; i++) {
    const turn = -Math.PI * 0.25 + ((i / (ribs - 1)) * 1.5 - 0.25) * Math.PI;
    ctx.save();
    ctx.rotate(turn);
    ctx.fillStyle = i % 2 === 0 ? look.goldLight : look.goldDark;
    ctx.beginPath();
    ctx.ellipse(0.4 * s, 0, 0.36 * s, 0.13 * s, 0, 0, TAU);
    ctx.fill();
    ctx.restore();
  }
  disc(ctx, look.goldDeep, 0, 0, 0.22 * s);
  disc(ctx, look.goldLight, -0.03 * s, -0.03 * s, 0.14 * s);
}

function frame(ctx: Ctx, look: Look, w: number, h: number, b: number, pixel: number, carved: boolean) {
  const { gold, goldLight, goldDark, goldDeep, ink } = look;
  ctx.fillStyle = withAlpha(ink, 0.34);
  ctx.beginPath();
  ctx.rect(-w / 2 - b * 0.72, -h / 2 - b * 0.5, w + b * 2.1, h + b * 2.1);
  ctx.fill();
  rect(ctx, goldDeep, -w / 2 - b * 1.06, -h / 2 - b * 1.06, w + b * 2.12, h + b * 2.12, b * 0.1);
  ring(ctx, w, h, b, b * 0.78, [goldLight, goldLight, goldDark, goldDark]);
  ring(ctx, w, h, b * 0.8, b * 0.34, [goldDark, goldDark, gold, goldLight]);
  ring(ctx, w, h, b * 0.36, b * 0.1, [goldLight, gold, goldDark, goldDark]);
  ring(ctx, w, h, b * 0.12, -b * 0.02, [goldDeep, goldDeep, goldDeep, goldDeep]);
  if (b * pixel > 9) {
    // Row of beads
    const r = b * 0.1;
    const track = [w / 2 + b * 0.56, h / 2 + b * 0.56] as const;
    for (const [paint, scale] of [[goldDeep, 1.35], [goldLight, 0.85]] as const) {
      ctx.fillStyle = paint;
      ctx.beginPath();
      for (const [along, across, flat] of [[track[0], track[1], true], [track[1], track[0], false]] as const) {
        const count = Math.floor((along * 2) / (r * 3.6));
        for (let i = 0; i <= count; i++) {
          const at = -along + (i / count) * along * 2;
          for (const side of [-across, across]) {
            const [x, y] = flat ? [at, side] : [side, at];
            ctx.moveTo(x + r * scale, y);
            ctx.arc(x, y, r * scale, 0, TAU);
          }
        }
      }
      ctx.fill();
    }
  }
  if (!carved || b * pixel < 4) return;
  for (const [sx, sy] of [[1, 1], [-1, 1], [1, -1], [-1, -1]]) {
    ctx.save();
    ctx.translate(sx * (w / 2 + b * 0.52), sy * (h / 2 + b * 0.52));
    ctx.scale(-sx, -sy);
    corner(ctx, look, b * 0.74);
    ctx.restore();
  }
  for (const [x, y, turn] of [[0, -h / 2 - b * 0.56, 0], [0, h / 2 + b * 0.56, Math.PI], [-w / 2 - b * 0.56, 0, -Math.PI / 2], [w / 2 + b * 0.56, 0, Math.PI / 2]]) {
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(turn);
    ctx.scale(b, b);
    for (const [paint, grow] of [[goldDeep, 1.12], [gold, 1]] as const) {
      ctx.fillStyle = paint;
      ctx.beginPath();
      ctx.moveTo(-1.5 * grow, 0.24);
      ctx.bezierCurveTo(-1.2, -0.34 * grow, -0.7, -0.1 * grow, -0.5, -0.5 * grow);
      ctx.bezierCurveTo(-0.3, -0.86 * grow, 0.3, -0.86 * grow, 0.5, -0.5 * grow);
      ctx.bezierCurveTo(0.7, -0.1 * grow, 1.2, -0.34 * grow, 1.5 * grow, 0.24);
      ctx.bezierCurveTo(0.8, 0.5 * grow, -0.8, 0.5 * grow, -1.5 * grow, 0.24);
      ctx.fill();
    }
    disc(ctx, goldDark, 0, -0.18, 0.34, 0.36);
    disc(ctx, goldLight, -0.05, -0.23, 0.24, 0.26);
    ctx.restore();
  }
}

// ── The room ────────────────────────────────────────────────────────────────

const SCENES = 6;
function windowView(ctx: Ctx, look: Look, scene: number, x: number, y: number, w: number, h: number, curtain: string) {
  const { ink, pale, sky, sun, leaf } = look;
  const night = scene === 2 || scene === 4;
  const air = scene === 1 ? lerpColor(sun, pale, 0.45) : night ? lerpColor(sky, ink, 0.6) : lerpColor(sky, pale, scene === 3 ? 0.4 : 0.66);
  rect(ctx, lerpColor(ink, pale, 0.12), x - 0.03, y - 0.03, w + 0.06, h + 0.06, 0.006);
  rect(ctx, pale, x - 0.022, y - 0.022, w + 0.044, h + 0.044);
  ctx.save();
  ctx.beginPath();
  ctx.rect(x, y, w, h);
  ctx.clip();
  rect(ctx, air, x, y, w, h);
  const hill = (color: string, top: number, lift: number) => curve(ctx, color, [x - 0.02, y + h * 1.1], [[x, y + h * top, x + w * 0.4, y + h * (top - lift), x + w * 1.1, y + h * (top + 0.1)], [x + w * 1.1, y + h * 1.1, x + w, y + h * 1.1, x, y + h * 1.1]]);
  if (scene === 0) {
    disc(ctx, sun, x + w * 0.68, y + h * 0.3, w * 0.17);
    hill(lerpColor(leaf, pale, 0.3), 0.68, 0.1);
    hill(leaf, 0.86, 0.14);
  } else if (scene === 1) {
    disc(ctx, lerpColor(sun, ink, 0.12), x + w * 0.5, y + h * 0.66, w * 0.26);
    rect(ctx, lerpColor(sky, ink, 0.2), x, y + h * 0.66, w, h);
    poly(ctx, pale, [[x + w * 0.3, y + h * 0.68], [x + w * 0.3, y + h * 0.4], [x + w * 0.56, y + h * 0.68]]);
    poly(ctx, ink, [[x + w * 0.16, y + h * 0.71], [x + w * 0.62, y + h * 0.71], [x + w * 0.52, y + h * 0.79], [x + w * 0.24, y + h * 0.79]]);
  } else if (scene === 2) {
    disc(ctx, pale, x + w * 0.6, y + h * 0.32, w * 0.2);
    disc(ctx, air, x + w * 0.7, y + h * 0.27, w * 0.17);
    for (const [u, v] of [[0.2, 0.2], [0.3, 0.5], [0.14, 0.7], [0.82, 0.62]]) disc(ctx, pale, x + w * u, y + h * v, w * 0.035);
    hill(lerpColor(leaf, ink, 0.55), 0.84, 0.12);
  } else if (scene === 3) {
    for (const [u, v, r] of [[0.3, 0.24, 0.2], [0.56, 0.18, 0.24], [0.8, 0.26, 0.17]]) disc(ctx, pale, x + w * u, y + h * v, w * r, w * r * 0.8);
    for (let i = 0; i < 9; i++) line(ctx, pale, 0.007, [[x + w * (0.12 + (i % 3) * 0.33 + Math.floor(i / 3) * 0.08), y + h * (0.46 + Math.floor(i / 3) * 0.17)], [x + w * (0.07 + (i % 3) * 0.33 + Math.floor(i / 3) * 0.08), y + h * (0.55 + Math.floor(i / 3) * 0.17)]]);
  } else if (scene === 4) {
    hill(pale, 0.82, 0.12);
    poly(ctx, lerpColor(leaf, ink, 0.3), [[x + w * 0.56, y + h * 0.26], [x + w * 0.8, y + h * 0.86], [x + w * 0.32, y + h * 0.86]]);
    for (let i = 0; i < 9; i++) disc(ctx, pale, x + w * ((i * 0.37 + 0.12) % 1), y + h * ((i * 0.23 + 0.1) % 0.8), w * 0.035);
  } else {
    hill(lerpColor(leaf, pale, 0.2), 0.84, 0.1);
    disc(ctx, look.brights[0], x + w * 0.52, y + h * 0.34, w * 0.25, w * 0.29);
    disc(ctx, pale, x + w * 0.52, y + h * 0.34, w * 0.09, w * 0.29);
    line(ctx, ink, 0.005, [[x + w * 0.36, y + h * 0.44], [x + w * 0.46, y + h * 0.64], [x + w * 0.58, y + h * 0.64], [x + w * 0.68, y + h * 0.44]]);
    rect(ctx, ink, x + w * 0.44, y + h * 0.62, w * 0.16, h * 0.08);
  }
  ctx.restore();
  rect(ctx, pale, x + w / 2 - 0.007, y, 0.014, h);
  rect(ctx, pale, x, y + h * 0.48, w, 0.014);
  rect(ctx, pale, x - 0.045, y + h + 0.014, w + 0.09, 0.028, 0.006);
  line(ctx, look.goldDark, 0.014, [[x - 0.09, y - 0.055], [x + w + 0.09, y - 0.055]]);
  for (const side of [-1, 1]) {
    ctx.save();
    ctx.translate(x + w / 2, y);
    ctx.scale(side, 1);
    curve(ctx, curtain, [w / 2 + 0.075, -0.05], [[w * 0.3, -0.05, w * 0.22, -0.05, w * 0.14, -0.05], [w * 0.2, h * 0.3, w * 0.44, h * 0.5, w * 0.5, h * 0.58], [w * 0.46, h * 0.8, w * 0.5, h + 0.02, w * 0.5, h + 0.07], [w * 0.6, h + 0.08, w / 2 + 0.06, h + 0.07, w / 2 + 0.08, h + 0.07]]);
    line(ctx, lerpColor(curtain, ink, 0.3), 0.007, [[w / 2 + 0.035, -0.04], [w / 2 + 0.02, h * 0.55], [w / 2 + 0.035, h + 0.05]]);
    disc(ctx, look.goldLight, w / 2 + 0.03, h * 0.58, 0.04, 0.014);
    ctx.restore();
  }
}

/** The painter, one unit tall, feet at the origin, turned to the left. */
function painter(ctx: Ctx, look: Look, pose: number, wall: string, smockRoll: number, skinRoll: number, dab: string) {
  const { ink, pale } = look;
  const smock = contrastingColor(wall, [pick(look.brights, smockRoll), ...look.brights, pale, ink], 2);
  const shade = lerpColor(smock, ink, 0.28);
  const skin = contrastingColor(wall, [pick(look.skins, skinRoll), ...look.skins, pale], 1.25);
  const trousers = contrastingColor(wall, [ink, pale], 1.8);
  const beret = contrastingColor(wall, [pick(look.brights, (smockRoll + 0.45) % 1), ...look.brights, pale, ink], 1.9);
  const hair = contrastingColor(skin, [ink, pale], 2);
  if (pose === 3) {
    // Up a stepladder
    for (const x of [-0.17, 0.17]) line(ctx, look.goldDark, 0.03, [[x, 0], [x * 0.75, -0.32]]);
    for (const y of [-0.08, -0.17]) line(ctx, look.goldDark, 0.026, [[-0.15, y], [0.15, y]]);
    rect(ctx, look.gold, -0.18, -0.35, 0.36, 0.045, 0.01);
    ctx.translate(0, -0.33);
  }
  line(ctx, trousers, 0.085, [[-0.05, -0.4], [-0.06, -0.04]]);
  line(ctx, trousers, 0.085, [[0.05, -0.4], [0.07, -0.04]]);
  curve(ctx, trousers, [-0.02, 0], [[-0.02, -0.07, -0.1, -0.08, -0.15, -0.03], [-0.18, 0, -0.1, 0.005, -0.02, 0]]);
  curve(ctx, trousers, [0.115, 0], [[0.115, -0.07, 0.03, -0.08, -0.015, -0.03], [-0.04, 0, 0.04, 0.005, 0.115, 0]]);
  // Far arm with the palette
  line(ctx, shade, 0.075, [[0.05, -0.7], [0.02, -0.56], [-0.1, -0.52]]);
  // Smock
  curve(ctx, smock, [-0.05, -0.8], [[-0.13, -0.78, -0.14, -0.7, -0.15, -0.6], [-0.16, -0.5, -0.2, -0.4, -0.22, -0.31], [-0.1, -0.27, 0.12, -0.27, 0.23, -0.31], [0.2, -0.45, 0.17, -0.62, 0.13, -0.74], [0.11, -0.8, 0.04, -0.82, -0.05, -0.8]]);
  curve(ctx, shade, [0.08, -0.7], [[0.12, -0.6, 0.18, -0.45, 0.23, -0.31], [0.16, -0.29, 0.1, -0.285, 0.05, -0.285], [0.12, -0.4, 0.1, -0.6, 0.08, -0.7]]);
  // Palette
  ctx.save();
  ctx.translate(-0.17, -0.5);
  ctx.rotate(-0.35);
  disc(ctx, contrastingColor(smock, [look.goldLight, pale, ink], 1.3), 0, 0, 0.135, 0.088);
  for (const [i, [x, y]] of ([[-0.07, -0.02], [-0.03, -0.05], [0.03, -0.05], [0.075, -0.015]] as const).entries()) disc(ctx, look.brights[i % look.brights.length], x, y, 0.021, 0.017);
  disc(ctx, smock, 0.03, 0.035, 0.022, 0.018);
  ctx.restore();
  // Head
  rect(ctx, lerpColor(skin, ink, 0.15), -0.045, -0.84, 0.08, 0.08);
  disc(ctx, hair, 0.035, -0.885, 0.082, 0.088);
  disc(ctx, skin, -0.02, -0.89, 0.08, 0.088);
  disc(ctx, skin, -0.1, -0.88, 0.024, 0.02);
  disc(ctx, skin, 0.04, -0.88, 0.02, 0.026);
  disc(ctx, ink === skin ? pale : ink, -0.058, -0.9, 0.011, 0.014);
  curve(ctx, hair, [-0.08, -0.855], [[-0.12, -0.87, -0.14, -0.84, -0.15, -0.815], [-0.12, -0.82, -0.08, -0.82, -0.03, -0.835], [-0.04, -0.85, -0.06, -0.86, -0.08, -0.855]]);
  ctx.save();
  ctx.translate(0.01, -0.965);
  ctx.rotate(0.22);
  disc(ctx, beret, 0.02, 0, 0.13, 0.05);
  line(ctx, beret, 0.02, [[0.02, -0.04], [0.03, -0.075]]);
  ctx.restore();
  // Near arm
  const arm: Dot[] = pose === 1 ? [[0.02, -0.71], [-0.02, -0.55], [-0.1, -0.76]] : pose === 2 ? [[0.0, -0.72], [-0.2, -0.75], [-0.4, -0.83]] : [[0.0, -0.72], [-0.15, -0.62], [-0.33, -0.76]];
  const [hx, hy] = arm[2];
  line(ctx, lerpColor(smock, contrastingColor(smock, [pale, ink], 1.5), 0.16), 0.078, [arm[0], arm[1], [hx * 0.85 + arm[1][0] * 0.15, hy * 0.85 + arm[1][1] * 0.15]]);
  disc(ctx, skin, hx, hy, 0.036);
  const wood = contrastingColor(wall, [look.goldLight, pale, ink], 1.6);
  if (pose === 1) return;
  if (pose === 2) {
    line(ctx, wood, 0.014, [[hx - 0.01, hy + 0.1], [hx - 0.01, hy - 0.14]]);
    disc(ctx, dab, hx - 0.01, hy - 0.16, 0.017, 0.034);
  } else {
    line(ctx, wood, 0.014, [[hx + 0.08, hy + 0.05], [hx - 0.13, hy - 0.08]]);
    disc(ctx, dab, hx - 0.15, hy - 0.092, 0.036, 0.018, 0.55);
  }
}

const CAT_POSES = 5;
/** A cat, about one unit tall when it sits, on the ground at the origin. */
function cat(ctx: Ctx, look: Look, pose: number, wall: string, fur: string) {
  const coat = contrastingColor(wall, [fur, look.ink, look.pale], 1.9);
  const mark = contrastingColor(coat, [look.sun, look.pale, look.ink], 2);
  const head = (x: number, y: number, r: number, face: boolean, asleep = false) => {
    poly(ctx, coat, [[x - r * 0.98, y - r * 0.1], [x - r * 0.86, y - r * 1.42], [x - r * 0.12, y - r * 0.82]]);
    poly(ctx, coat, [[x + r * 0.98, y - r * 0.1], [x + r * 0.86, y - r * 1.42], [x + r * 0.12, y - r * 0.82]]);
    disc(ctx, coat, x, y, r * 1.06, r * 0.9);
    if (!face) return;
    for (const side of [-1, 1]) {
      if (asleep) line(ctx, mark, r * 0.12, [[x + side * r * 0.6, y], [x + side * r * 0.42, y + r * 0.12], [x + side * r * 0.24, y]]);
      else disc(ctx, mark, x + side * r * 0.42, y - r * 0.02, r * 0.2, r * 0.24);
    }
    poly(ctx, mark, [[x - r * 0.12, y + r * 0.3], [x + r * 0.12, y + r * 0.3], [x, y + r * 0.44]]);
  };
  const tail = (width: number, start: Dot, a: Dot, b: Dot, end: Dot) => {
    ctx.strokeStyle = coat;
    ctx.lineWidth = width;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(...start);
    ctx.bezierCurveTo(...a, ...b, ...end);
    ctx.stroke();
  };
  if (pose === 0) {
    // Looks at the picture, seen from behind
    tail(0.1, [0.16, -0.06], [0.6, 0.06], [0.7, -0.3], [0.5, -0.38]);
    curve(ctx, coat, [-0.3, 0], [[-0.36, -0.3, -0.2, -0.5, -0.14, -0.68], [-0.05, -0.76, 0.05, -0.76, 0.14, -0.68], [0.2, -0.5, 0.36, -0.3, 0.3, 0]]);
    head(0, -0.76, 0.2, false);
  } else if (pose === 1) {
    disc(ctx, coat, 0, -0.2, 0.44, 0.22);
    head(-0.32, -0.2, 0.18, true, true);
    tail(0.1, [0.36, -0.12], [0.5, 0.02], [0.1, 0.04], [-0.14, -0.03]);
  } else if (pose === 2) {
    tail(0.09, [0.34, -0.42], [0.62, -0.5], [0.4, -0.86], [0.62, -0.94]);
    ctx.fillStyle = coat;
    ctx.beginPath();
    ctx.roundRect(-0.36, -0.52, 0.76, 0.28, 0.14);
    ctx.fill();
    for (const [x, lean] of [[-0.29, -0.07], [-0.17, 0.05], [0.22, -0.05], [0.33, 0.07]]) line(ctx, coat, 0.1, [[x, -0.34], [x + lean, -0.04]]);
    head(-0.42, -0.6, 0.17, true);
  } else if (pose === 3) {
    // A good stretch
    tail(0.09, [0.34, -0.5], [0.5, -0.7], [0.34, -0.86], [0.5, -1.0]);
    curve(ctx, coat, [-0.5, 0], [[-0.4, -0.14, -0.1, -0.2, 0.1, -0.44], [0.2, -0.58, 0.44, -0.58, 0.44, -0.36], [0.44, -0.2, 0.4, -0.1, 0.42, 0], [0.34, 0, 0.3, 0, 0.26, 0], [0.26, -0.12, 0.2, -0.2, 0.1, -0.2], [-0.1, -0.14, -0.1, 0, -0.5, 0]]);
    head(-0.34, -0.28, 0.17, true);
  } else {
    tail(0.1, [0.1, -0.05], [0.5, 0.05], [0.52, -0.2], [0.36, -0.2]);
    curve(ctx, coat, [-0.24, 0], [[-0.26, -0.2, -0.22, -0.4, -0.12, -0.62], [0, -0.7, 0.1, -0.62, 0.16, -0.5], [0.34, -0.3, 0.34, -0.1, 0.3, 0]]);
    head(-0.08, -0.72, 0.19, true);
    disc(ctx, mark, -0.13, -0.42, 0.06, 0.1);
  }
}

interface Story {
  /** One entry per step into the depth. */
  steps: { wall: string; floor: string; scene: number; pose: number; cat: number; catX: number; smock: number; skin: number; extra: number; curtain: string; stripes: number }[];
  fur: string;
  tilt: number;
}

function room(ctx: Ctx, look: Look, story: Story, level: number, last: number, pixel: number) {
  const { ink, pale } = look;
  const step = story.steps[level];
  const { wall, floor } = step;
  const [left, top] = [-WIDE / 2, -0.5];
  rect(ctx, wall, left, top, WIDE, 1);
  const paper = lerpColor(wall, contrastingColor(wall, [pale, ink], 1.5), 0.13);
  if (step.stripes < 0.55) for (let x = left + 0.03; x < -left; x += 0.11) rect(ctx, paper, x, top, 0.045, 1);
  else if (pixel > 110) for (let i = 0; i < 60; i++) disc(ctx, paper, left + 0.05 + (i % 12) * 0.122 + (Math.floor(i / 12) % 2) * 0.06, top + 0.09 + Math.floor(i / 12) * 0.15, 0.016, 0.024);
  // Cornice, wainscot and boards
  rect(ctx, pale, left, top, WIDE, 0.035);
  rect(ctx, lerpColor(wall, ink, 0.3), left, top + 0.035, WIDE, 0.012);
  rect(ctx, lerpColor(floor, ink, 0.35), left, FLOOR - 0.045, WIDE, 0.05);
  rect(ctx, floor, left, FLOOR, WIDE, 0.5 - FLOOR);
  const seam = lerpColor(floor, ink, 0.25);
  for (let i = -6; i <= 6; i++) line(ctx, seam, 0.006, [[i * 0.1, FLOOR], [i * 0.19, 0.5]]);

  windowView(ctx, look, step.scene, -0.655, -0.36, 0.17, 0.42, step.curtain);
  // Rug
  poly(ctx, step.curtain, [[-0.4, 0.3], [0.3, 0.3], [0.38, 0.46], [-0.5, 0.46]]);
  poly(ctx, lerpColor(step.curtain, pale, 0.6), [[-0.375, 0.318], [0.28, 0.318], [0.34, 0.442], [-0.46, 0.442]]);
  poly(ctx, step.curtain, [[-0.35, 0.334], [0.262, 0.334], [0.305, 0.426], [-0.424, 0.426]]);

  ctx.save();
  ctx.translate(INNER.x, INNER.y);
  ctx.rotate(story.tilt);
  picture(ctx, look, story, level + 1, last, SHRINK, pixel * SHRINK);
  ctx.restore();

  if (step.extra < 0.4) {
    // Plant beside the painter
    const leaf = contrastingColor(wall, [look.leaf, lerpColor(look.leaf, ink, 0.4), pale, ink], 1.5);
    for (const [turn, long] of [[-0.9, 0.2], [-0.45, 0.27], [0, 0.31], [0.45, 0.27], [0.9, 0.2]]) {
      ctx.save();
      ctx.translate(-0.57, 0.26);
      ctx.rotate(turn);
      disc(ctx, Math.abs(turn) === 0.45 ? lerpColor(leaf, ink, 0.25) : leaf, 0, -long / 2, 0.032, long / 2);
      ctx.restore();
    }
    poly(ctx, look.goldDark, [[-0.635, 0.24], [-0.505, 0.24], [-0.525, 0.38], [-0.615, 0.38]]);
  } else if (step.extra < 0.7) {
    // Paint pots and a rolled canvas
    for (const [x, tint] of [[-0.6, 0], [-0.52, 1]] as const) {
      rect(ctx, look.goldLight, x - 0.034, 0.3, 0.068, 0.085, 0.008);
      disc(ctx, look.brights[(tint + level) % look.brights.length], x, 0.302, 0.034, 0.014);
      rect(ctx, look.brights[(tint + level) % look.brights.length], x - 0.02, 0.3, 0.018, 0.05, 0.008);
    }
  } else {
    // Stool with a teapot
    for (const x of [-0.045, 0.045]) line(ctx, look.goldDark, 0.018, [[-0.575 + x * 0.7, 0.22], [-0.575 + x * 1.3, 0.39]]);
    disc(ctx, look.gold, -0.575, 0.215, 0.075, 0.02);
    disc(ctx, step.curtain, -0.575, 0.165, 0.042, 0.038);
    line(ctx, step.curtain, 0.013, [[-0.54, 0.17], [-0.505, 0.14]]);
    disc(ctx, look.goldLight, -0.575, 0.125, 0.01);
  }
  ctx.save();
  ctx.translate(-0.3 + step.catX * 0.32, 0.42);
  ctx.scale(0.25, 0.25);
  cat(ctx, look, step.cat, step.curtain, story.fur);
  ctx.restore();
  ctx.save();
  ctx.translate(step.pose === 1 ? 0.56 : 0.52, 0.45);
  const tall = step.pose === 3 ? 0.52 : 0.63;
  ctx.scale(tall, tall);
  painter(ctx, look, step.pose, wall, step.smock, step.skin, look.brights[level % look.brights.length]);
  ctx.restore();
}

/** One framed picture, `size` high, with everything that hangs inside it. */
function picture(ctx: Ctx, look: Look, story: Story, level: number, last: number, size: number, pixel: number) {
  const [w, h] = [WIDE * size, size];
  frame(ctx, look, w, h, size * 0.088, pixel / size, true);
  ctx.save();
  ctx.beginPath();
  ctx.rect(-w / 2, -h / 2, w, h);
  ctx.clip();
  ctx.scale(size, size);
  if (level > last || pixel < 9) {
    // The end of the tunnel is light.
    rect(ctx, look.pale, -WIDE / 2, -0.5, WIDE, 1);
    disc(ctx, look.sun, 0, 0, 0.3);
  } else {
    room(ctx, look, story, level, last, pixel);
  }
  // The frame throws a shadow into the picture.
  poly(ctx, withAlpha(look.ink, 0.22), [[-WIDE / 2, -0.5], [WIDE / 2, -0.5], [WIDE / 2, -0.47], [-WIDE / 2 + 0.03, -0.47], [-WIDE / 2 + 0.03, 0.5], [-WIDE / 2, 0.5]]);
  ctx.restore();
}

// ── The small pictures ──────────────────────────────────────────────────────

function smallPicture(ctx: Ctx, look: Look, w: number, h: number, pixel: number, random: Rand) {
  const [kind, tint, second, furRoll, oval] = rolls(random, 5);
  const { ink, pale } = look;
  const b = Math.min(w, h) * 0.13;
  const paper = pick(look.walls, tint);
  const bright = contrastingColor(paper, [pick(look.brights, second), ...look.brights, pale, ink], 1.8);
  const round = oval < 0.45;
  if (round) {
    disc(ctx, withAlpha(ink, 0.32), b * 0.5, b * 0.6, w / 2 + b, h / 2 + b);
    for (const [paint, grow] of [[look.goldDeep, 1.08], [look.gold, 1], [look.goldLight, 0.72], [look.goldDark, 0.42], [look.goldDeep, 0.1]] as const) disc(ctx, paint, 0, 0, w / 2 + b * grow, h / 2 + b * grow);
    ctx.save();
    ctx.translate(0, -h / 2 - b * 0.75);
    corner(ctx, look, b * 0.62);
    ctx.restore();
  } else {
    frame(ctx, look, w, h, b, pixel, false);
  }
  ctx.save();
  ctx.beginPath();
  if (round) ctx.ellipse(0, 0, w / 2, h / 2, 0, 0, TAU);
  else ctx.rect(-w / 2, -h / 2, w, h);
  ctx.clip();
  rect(ctx, paper, -w / 2, -h / 2, w, h);
  const s = Math.min(w, h);
  ctx.scale(s, s);
  if (kind < 0.27) {
    // Portrait of the cat
    const fur = contrastingColor(paper, [furRoll < 0.5 ? ink : pale, pale, ink], 1.9);
    disc(ctx, fur, 0, 0.56, 0.36, 0.36);
    poly(ctx, bright, [[-0.22, 0.2], [0.22, 0.2], [0.2, 0.3], [-0.2, 0.3]]);
    ctx.save();
    ctx.translate(0, 0.86);
    ctx.scale(1.18, 1.18);
    const mark = contrastingColor(fur, [look.sun, pale, ink], 2);
    for (const side of [-1, 1]) poly(ctx, fur, [[side * 0.24, -0.72], [side * 0.23, -1.06], [side * 0.03, -0.9]]);
    disc(ctx, fur, 0, -0.72, 0.26, 0.215);
    for (const side of [-1, 1]) {
      disc(ctx, mark, side * 0.1, -0.74, 0.05, 0.058);
      disc(ctx, fur, side * 0.1, -0.74, 0.016, 0.045);
    }
    poly(ctx, mark, [[-0.03, -0.65], [0.03, -0.65], [0, -0.615]]);
    ctx.restore();
  } else if (kind < 0.52) {
    // Vase
    const leaf = contrastingColor(paper, [look.leaf, ink, pale], 1.5);
    for (const [x, y, r] of [[-0.17, -0.12, 0.1], [0.16, -0.16, 0.11], [0, -0.28, 0.13]]) {
      line(ctx, leaf, 0.025, [[0, 0.16], [x, y]]);
      for (let i = 0; i < 6; i++) disc(ctx, bright, x + Math.cos((i / 6) * TAU) * r * 0.6, y + Math.sin((i / 6) * TAU) * r * 0.6, r * 0.45);
      disc(ctx, look.goldLight, x, y, r * 0.36);
    }
    const pot = contrastingColor(paper, [pick(look.brights, (second + 0.5) % 1), pale, ink], 1.6);
    curve(ctx, pot, [-0.1, 0.08], [[-0.05, 0.16, -0.22, 0.2, -0.2, 0.32], [-0.18, 0.44, -0.1, 0.46, 0, 0.46], [0.1, 0.46, 0.18, 0.44, 0.2, 0.32], [0.22, 0.2, 0.05, 0.16, 0.1, 0.08]]);
  } else if (kind < 0.76) {
    // Fruit in a bowl
    const table = contrastingColor(paper, [look.goldDark, ink, pale], 1.5);
    rect(ctx, table, -2, 0.26, 4, 2);
    const pear = contrastingColor(paper, [look.leaf, pale, ink], 1.4);
    curve(ctx, pear, [0.13, -0.32], [[0.24, -0.32, 0.2, -0.16, 0.27, -0.06], [0.34, 0.08, 0.28, 0.2, 0.13, 0.2], [-0.04, 0.2, -0.06, 0.06, 0.0, -0.06], [0.06, -0.16, 0.02, -0.32, 0.13, -0.32]]);
    line(ctx, contrastingColor(paper, [ink, pale], 1.8), 0.025, [[0.13, -0.31], [0.17, -0.41]]);
    disc(ctx, bright, -0.13, 0.04, 0.16, 0.15);
    disc(ctx, lerpColor(bright, pale, 0.5), -0.19, -0.02, 0.035, 0.045);
    line(ctx, contrastingColor(paper, [ink, pale], 1.8), 0.025, [[-0.13, -0.08], [-0.1, -0.18]]);
    curve(ctx, contrastingColor(table, [pale, ink], 1.5), [-0.36, 0.1], [[-0.32, 0.34, -0.14, 0.38, 0, 0.38], [0.14, 0.38, 0.32, 0.34, 0.36, 0.1], [0.12, 0.17, -0.12, 0.17, -0.36, 0.1]]);
  } else {
    // Small sea piece
    disc(ctx, bright, 0.14, -0.14, 0.15);
    const sea = contrastingColor(paper, [look.sky, ink, pale], 1.4);
    rect(ctx, sea, -2, 0.08, 4, 2);
    poly(ctx, pale, [[-0.08, 0.1], [-0.08, -0.26], [0.16, 0.1]]);
    poly(ctx, contrastingColor(sea, [ink, pale], 1.6), [[-0.28, 0.14], [0.24, 0.14], [0.14, 0.25], [-0.18, 0.25]]);
  }
  ctx.restore();
}

// scheme-mode: semantic — the most golden colour makes the frames, the others paint the rooms
export const pictureInPictureFrames: PatternGenerator = {
  name: 'picture-in-picture-frames',
  displayName: 'Picture in Picture Frames',
  description:
    'Carved golden frames show a studio in which the same picture hangs again, smaller and turned a little, and so on into the depth. The painter, the cat and the view from the window change at every step. Droste effect, recursion, gallery wall, optical illusion.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const frameSize = getParam(options, paramDefs, 'frameSize');
    const depthSteps = getParam(options, paramDefs, 'depthSteps');
    const tilt = getParam(options, paramDefs, 'tilt');
    const granularity = getParam(options, paramDefs, 'granularity');

    const byLight = [bg, ...fgColors].sort((a, b) => contrastRatio(b, '#000000') - contrastRatio(a, '#000000'));
    const pale = byLight[0];
    const ink = byLight[byLight.length - 1];
    const colours = withoutColor(withoutColor(fgColors, ink), pale);
    const gold = nearestHue(colours, 42);
    const brights = withoutColor(colours, gold);
    const one = brights.every((color) => contrastRatio(color, gold) < 1.15);
    const look: Look = {
      bg,
      ink,
      pale,
      gold,
      goldLight: lerpColor(gold, pale, 0.55),
      goldDark: lerpColor(gold, ink, 0.32),
      goldDeep: lerpColor(gold, ink, 0.62),
      sky: nearestHue(brights, 210),
      leaf: nearestHue(brights, 135),
      sun: gold,
      walls: one ? [lerpColor(pale, gold, 0.25), lerpColor(gold, ink, 0.45), lerpColor(pale, gold, 0.55)] : brights.map((color, i) => (i % 2 === 0 ? color : lerpColor(color, pale, 0.6))),
      brights,
      skins: hasWarmth(fgColors) ? ['#f1c9a5', '#c98d62', '#8a5a3c'] : [lerpColor(brights[0], pale, 0.72), lerpColor(brights[0], pale, 0.5)],
    };

    const unit = Math.min(width, height) / granularity;
    const place = forkPlaces(rand);
    const visible = pictureTest({ width, height }, { unit });
    const [shiftX, shiftY, paperRoll] = rolls(place(0), 3);
    const halfX = width / 2 / unit;
    const halfY = height / 2 / unit;
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);

    // Wallpaper of the gallery
    const mark = lerpColor(bg, pick(brights, paperRoll), 0.17);
    const pitch = 0.17;
    ctx.fillStyle = mark;
    ctx.beginPath();
    for (let row = -Math.ceil(halfY / pitch) * 2; row <= Math.ceil(halfY / pitch) * 2; row++) {
      for (let col = -Math.ceil(halfX / pitch) - 1; col <= Math.ceil(halfX / pitch) + 1; col++) {
        const [x, y] = [(col + (row & 1) * 0.5) * pitch, row * pitch * 0.5];
        if (!visible(x, y, 0.06)) continue;
        ctx.moveTo(x, y - 0.052);
        ctx.bezierCurveTo(x + 0.014, y - 0.02, x + 0.04, y - 0.014, x + 0.034, y + 0.01);
        ctx.bezierCurveTo(x + 0.03, y + 0.03, x + 0.012, y + 0.026, x, y + 0.046);
        ctx.bezierCurveTo(x - 0.012, y + 0.026, x - 0.03, y + 0.03, x - 0.034, y + 0.01);
        ctx.bezierCurveTo(x - 0.04, y - 0.014, x - 0.014, y - 0.02, x, y - 0.052);
      }
    }
    ctx.fill();

    const cord = contrastingColor(bg, [look.goldDark, ink, pale], 1.6);
    const hang = (x: number, y: number, spread: number, rise: number) => {
      line(ctx, cord, 0.006, [[x - spread, y], [x, y - rise], [x + spread, y]]);
      disc(ctx, look.goldDeep, x, y - rise, 0.015);
      disc(ctx, look.goldLight, x - 0.002, y - rise - 0.002, 0.009);
    };

    const size = 0.565 * frameSize;
    const outer = size * (WIDE + 0.2);
    const spare = CELL_X - outer;
    const cols = Math.ceil(halfX / CELL_X) + 1;
    const rows = Math.ceil(halfY / CELL_Y) + 1;
    for (let row = -rows; row <= rows; row++) {
      const offset = place(1, row)();
      for (let col = -cols; col <= cols; col++) {
        const random = place(2, col, row);
        const [jx, jy, lean, mirror, turn, wallRoll, furRoll, sceneRoll, poseRoll, catRoll, stack, smallRoll] = rolls(random, 12);
        const x = (col + (shiftX - 0.5) * 0.7 + (offset - 0.5) * 0.5) * CELL_X + (jx - 0.5) * 0.06;
        const y = (row + (shiftY - 0.5) * 0.5) * CELL_Y + (jy - 0.5) * 0.05;
        if (visible(x, y, 1)) {
          const story: Story = {
            fur: furRoll < 0.6 ? ink : pale,
            tilt: ((turn < 0.5 ? -tilt : tilt) * Math.PI) / 180,
            steps: Array.from({ length: 9 }, (_, i) => {
              const own = place(3, col, row, i);
              const [stripes, catX, smock, skin, extra, curtainRoll] = rolls(own, 6);
              const wall = look.walls[(Math.floor(wallRoll * look.walls.length) + i) % look.walls.length];
              return {
                wall,
                floor: lerpColor(contrastingColor(wall, [look.goldLight, look.goldDark, pale], 1.25), ink, 0.08),
                scene: (Math.floor(sceneRoll * SCENES) + i * 5) % SCENES,
                pose: (Math.floor(poseRoll * 4) + i * 3) % 4,
                cat: (Math.floor(catRoll * CAT_POSES) + i * 2) % CAT_POSES,
                catX,
                smock,
                skin,
                extra,
                curtain: contrastingColor(wall, [pick(brights, curtainRoll), ...brights, pale, ink], 1.7),
                stripes,
              };
            }),
          };
          hang(x, y - size * 0.56, size * 0.3, size * 0.18);
          ctx.save();
          ctx.translate(x, y);
          ctx.rotate((lean - 0.5) * 0.07);
          if (mirror < 0.5) ctx.scale(-1, 1);
          picture(ctx, look, story, 0, depthSteps - 1, size, size * unit);
          ctx.restore();
        }
        const sx = x + outer / 2 + spare / 2 - 0.01;
        if (!visible(sx, y, 0.6)) continue;
        const w = Math.min(0.31, spare * 0.64);
        const tall = stack < 0.72;
        const spots: Dot[] = tall ? [[-0.21, 0.94], [0.21, 0.94]] : [[0, 1.5]];
        for (const [i, [dy, ratio]] of spots.entries()) {
          const own = place(4, col, row, i);
          const [dx, tip] = rolls(own, 2);
          const h = Math.min(tall ? 0.27 : 0.46, w * ratio * (0.9 + smallRoll * 0.3));
          const [cx, cy] = [sx + (dx - 0.5) * 0.03, y + dy];
          hang(cx, cy - h * 0.55, w * 0.25, 0.06);
          ctx.save();
          ctx.translate(cx, cy);
          ctx.rotate((tip - 0.5) * 0.1);
          smallPicture(ctx, look, w, h, unit, own);
          ctx.restore();
        }
      }
    }
    ctx.restore();
  },
};
