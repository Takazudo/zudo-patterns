import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  contrastRatio,
  createRandom,
  getParam,
  getStaticParamKeys,
  lerpColor,
  randomizeDefaults,
} from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, tossLayout, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'armWidth', label: 'Arm Width', min: 0.75, max: 1.5, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'curl', label: 'Curl', min: 0.2, max: 1, step: 0.05, defaultValue: 0.6 },
  { type: 'slider', key: 'suckers', label: 'Suckers (few to many)', min: 0.2, max: 1, step: 0.05, defaultValue: 0.6 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
const ARMS = 8;
const SAMPLES = 110;
/** Distance between two animals, as a share of the canvas's short side. */
const SPACING_X = 1.2;
const SPACING_Y = 0.92;
/** No arm reaches further from its animal than this. */
const REACH = 1.6;
const BIN = 0.12;
type Ctx = CanvasRenderingContext2D;

interface Octopus {
  id: number;
  x: number;
  y: number;
  size: number;
  tilt: number;
  color: string;
  under: string;
  rand: Rand;
}

interface Sucker {
  /** Place along the arm, counted in samples. */
  at: number;
  side: number;
  r: number;
}

interface Arm {
  id: number;
  owner: Octopus;
  x: Float64Array;
  y: Float64Array;
  nx: Float64Array;
  ny: Float64Array;
  w: Float64Array;
  /** The sucker side: the inside of the final curl. */
  inner: 1 | -1;
  /** First sample of the wound-up tip. It always lies on top, so every spiral stays whole. */
  coil: number;
  /** From here on the turns lie close together. */
  tight: number;
  suckers: Sucker[];
  box: [number, number, number, number];
}

/** A long arm that leaves the head at `heading`, sways, and winds up into a spiral. */
function growArm(owner: Octopus, id: number, slot: number, armWidth: number, curl: number, suckers: number, random: Rand): Arm {
  const spread = (slot / (ARMS - 1)) * 2 - 1;
  const outward = spread === 0 ? 1 : Math.sign(spread);
  const heading = Math.PI / 2 - spread * 1.95 + (random() - 0.5) * 0.24 + owner.tilt;
  const length = owner.size * (1.24 + random() * 0.56);
  const sway = (0.35 + random() * 0.45) * (random() < 0.5 ? -1 : 1);
  const phase = random() * 0.8;
  // Upper arms arch over and hang down, lower ones swing out and up.
  const inner = (random() < 0.78 ? -outward : outward) as 1 | -1;
  const turns = 1.1 + curl * 5.4 + random() * 0.7;
  const start = 0.3 + random() * 0.14;
  const base = 0.128 * owner.size * armWidth;
  const arm: Arm = {
    id,
    owner,
    x: new Float64Array(SAMPLES + 1),
    y: new Float64Array(SAMPLES + 1),
    nx: new Float64Array(SAMPLES + 1),
    ny: new Float64Array(SAMPLES + 1),
    w: new Float64Array(SAMPLES + 1),
    inner,
    coil: SAMPLES + 1,
    tight: SAMPLES + 1,
    suckers: [],
    box: [Infinity, Infinity, -Infinity, -Infinity],
  };
  const along = (j: number) => 1 - (1 - j / SAMPLES) ** 1.75;
  const angleAt = (t: number) => {
    const wound = Math.max(0, (t - start) / (1 - start));
    return (
      heading +
      sway * Math.sin((t * 1.5 + phase) * Math.PI) * (1 - t) -
      sway * Math.sin(phase * Math.PI) -
      inner * turns * Math.log(1 - wound * 0.985)
    );
  };
  let x = owner.x + Math.cos(heading) * 0.05 * owner.size;
  let y = owner.y + 0.05 * owner.size + Math.sin(heading) * 0.03 * owner.size;
  for (let j = 0; j <= SAMPLES; j++) {
    const t = along(j);
    if (j > 0) {
      const before = along(j - 1);
      const angle = angleAt((t + before) / 2);
      x += Math.cos(angle) * (t - before) * length;
      y += Math.sin(angle) * (t - before) * length;
    }
    const angle = angleAt(t);
    const wound = -turns * Math.log(1 - Math.max(0, (t - start) / (1 - start)) * 0.985);
    if (wound > Math.PI * 1.15) arm.coil = Math.min(arm.coil, j);
    if (wound > Math.PI * 3) arm.tight = Math.min(arm.tight, j);
    arm.x[j] = x;
    arm.y[j] = y;
    arm.nx[j] = -Math.sin(angle);
    arm.ny[j] = Math.cos(angle);
    arm.w[j] = base * (0.96 * (1 - t) ** 0.78 + 0.04);
    arm.box = [Math.min(arm.box[0], x), Math.min(arm.box[1], y), Math.max(arm.box[2], x), Math.max(arm.box[3], y)];
  }
  // Two staggered rows that shrink with the arm.
  let row = 0;
  let next = 0.13 * length;
  for (let j = 1; j <= SAMPLES; j++) {
    const from = along(j - 1) * length;
    const to = along(j) * length;
    while (next < to) {
      const w = arm.w[j];
      const pitch = w * (0.56 - 0.2 * suckers);
      if (w < base * 0.1) return arm;
      arm.suckers.push({ at: j - 1 + (next - from) / (to - from), side: row % 2 === 0 ? 0.33 : 0.04, r: pitch * (0.34 + 0.24 * suckers) });
      row++;
      next += pitch;
    }
  }
  return arm;
}

const hashPair = (a: number, b: number) => {
  let hash = Math.imul(a ^ 0x9e3779b1, 0x85ebca6b) ^ Math.imul(b + 0x7f4a7c15, 0xc2b2ae35);
  hash = Math.imul(hash ^ (hash >>> 15), 0x2c1b3c6d);
  return (hash ^ (hash >>> 13)) >>> 0;
};
interface Piece {
  arm: Arm;
  from: number;
  to: number;
  level: number;
}

class ArmGrid {
  private bins = new Map<number, number[]>();
  constructor(private arms: readonly Arm[]) {
    arms.forEach((arm, a) => {
      for (let j = 0; j <= SAMPLES; j++) {
        const key = this.key(Math.floor(arm.x[j] / BIN), Math.floor(arm.y[j] / BIN));
        const bin = this.bins.get(key);
        if (bin) bin.push(a * 256 + j);
        else this.bins.set(key, [a * 256 + j]);
      }
    });
  }
  private key(bx: number, by: number) {
    return bx * 65536 + by;
  }
  /** Whether an arm sample that passes `test` has its ribbon within `reach` of (x, y). */
  near(x: number, y: number, reach: number, test: (arm: number, sample: number) => boolean): boolean {
    const cells = Math.ceil((reach + 0.11) / BIN);
    const bx = Math.floor(x / BIN);
    const by = Math.floor(y / BIN);
    for (let cy = by - cells; cy <= by + cells; cy++) {
      for (let cx = bx - cells; cx <= bx + cells; cx++) {
        for (const entry of this.bins.get(this.key(cx, cy)) ?? []) {
          const a = entry >> 8;
          const j = entry & 255;
          const arm = this.arms[a];
          if (Math.hypot(arm.x[j] - x, arm.y[j] - y) < reach + arm.w[j] / 2 && test(a, j)) return true;
        }
      }
    }
    return false;
  }
}

/**
 * Cut an arm into pieces, but only where nothing else touches it. The pieces of
 * all arms can then be stacked in any order: that weaves the arms over and under
 * each other, and no crossing is ever interrupted.
 */
function cutPieces(arm: Arm, index: number, grid: ArmGrid, heads: readonly Octopus[], gap: number): Piece[] {
  const free: boolean[] = [];
  for (let j = 0; j <= SAMPLES; j++) {
    const touched = grid.near(
      arm.x[j],
      arm.y[j],
      arm.w[j] / 2 + gap * 1.5,
      (other, k) => other !== index || (Math.abs(k - j) > 12 && Math.max(j, k) >= arm.coil),
    );
    free.push(!touched);
  }
  const cuts = [0];
  for (let j = 1; j < SAMPLES; j++) {
    if (!free[j]) continue;
    let end = j;
    while (end < SAMPLES && free[end + 1]) end++;
    if (end < SAMPLES && end - j >= 3) cuts.push((j + end) >> 1);
    j = end;
  }
  cuts.push(SAMPLES);
  const strangers = heads.filter((head) => head !== arm.owner);
  return cuts.slice(1).map((to, i) => {
    const from = cuts[i];
    // Wound tips stay on top, so every spiral can be seen whole. An arm that would cross a face goes behind it.
    let level = (hashPair(arm.id, from) % 65536) / 65536 + (to > arm.coil + 8 ? 1 : 0);
    for (let j = from; j <= to; j += 2) {
      if (strangers.some(({ x, y, size }) => Math.hypot(arm.x[j] - x, arm.y[j] - y - 0.03) < 0.2 * size + arm.w[j] / 2)) {
        level -= 2;
        break;
      }
    }
    return { arm, from, to, level };
  });
}

/** One long edge of an arm, as a smooth curve. `side` is a share of the width: 0.5 is the rim. */
function traceSide(ctx: Ctx, arm: Arm, from: number, to: number, side: (j: number) => number, begin: boolean) {
  const step = to >= from ? 1 : -1;
  const at = (j: number): [number, number] => {
    const offset = side(j) * arm.w[j];
    return [arm.x[j] + arm.nx[j] * offset, arm.y[j] + arm.ny[j] * offset];
  };
  let [x, y] = at(from);
  if (begin) ctx.moveTo(x, y);
  else ctx.lineTo(x, y);
  for (let j = from; j !== to; j += step) {
    const [nextX, nextY] = at(j + step);
    ctx.quadraticCurveTo(x, y, (x + nextX) / 2, (y + nextY) / 2);
    [x, y] = [nextX, nextY];
  }
  ctx.lineTo(x, y);
}

const RIM = () => 0.5;
const OTHER_RIM = () => -0.5;

function drawPiece(ctx: Ctx, { arm, from, to }: Piece, gap: number, bg: string) {
  // The wound part goes down in short steps, so a turn can lie on the turn before it.
  for (let at = from; at < to; ) {
    const next = at >= arm.coil - 12 ? Math.min(to, at + 9) : Math.min(to, Math.max(at + 1, arm.coil - 12));
    drawStretch(ctx, arm, at, next, gap, bg);
    at = next;
  }
}

function drawStretch(ctx: Ctx, arm: Arm, from: number, to: number, gap: number, bg: string) {
  const start = Math.max(0, from - 1);
  const end = Math.min(SAMPLES, to + 1);
  const { color, under } = arm.owner;
  ctx.lineCap = 'butt';
  ctx.lineJoin = 'round';
  ctx.strokeStyle = bg;
  ctx.lineWidth = gap * 2;
  ctx.beginPath();
  traceSide(ctx, arm, from, to, RIM, true);
  traceSide(ctx, arm, from, to, OTHER_RIM, true);
  ctx.stroke();
  // Close the narrow spaces between the turns of a spiral, so nothing shows through them.
  if (start >= arm.tight) {
    ctx.lineWidth = arm.w[start] * 1.5;
    ctx.beginPath();
    traceSide(ctx, arm, from, to, () => 0, true);
    ctx.stroke();
  }
  ctx.fillStyle = color;
  ctx.beginPath();
  traceSide(ctx, arm, start, end, RIM, true);
  traceSide(ctx, arm, end, start, OTHER_RIM, false);
  ctx.closePath();
  ctx.fill();
  if (end >= SAMPLES) {
    ctx.beginPath();
    ctx.arc(arm.x[SAMPLES], arm.y[SAMPLES], arm.w[SAMPLES] / 2, 0, TAU);
    ctx.fill();
  }

  // Pale underside. Its edge starts at the rim and moves in as the arm leaves the head.
  ctx.fillStyle = under;
  ctx.beginPath();
  traceSide(ctx, arm, start, end, () => arm.inner * 0.5, true);
  traceSide(ctx, arm, end, start, (j) => arm.inner * (0.5 - 0.68 * Math.min(1, Math.max(0, (j - 7) / 18))), false);
  ctx.closePath();
  ctx.fill();

  for (const [paint, scale] of [[color, 1], [under, 0.42]] as const) {
    ctx.fillStyle = paint;
    ctx.beginPath();
    for (const { at, side, r } of arm.suckers) {
      const j = Math.min(SAMPLES - 1, Math.floor(at));
      const step = Math.hypot(arm.x[j + 1] - arm.x[j], arm.y[j + 1] - arm.y[j]);
      if (at > end || (start - at) * step > r) continue;
      const t = at - j;
      const k = j + 1;
      const offset = arm.inner * side * (arm.w[j] + (arm.w[k] - arm.w[j]) * t);
      const x = arm.x[j] + (arm.x[k] - arm.x[j]) * t + arm.nx[j] * offset;
      const y = arm.y[j] + (arm.y[k] - arm.y[j]) * t + arm.ny[j] * offset;
      ctx.moveTo(x + r * scale, y);
      ctx.arc(x, y, r * scale, 0, TAU);
    }
    ctx.fill();
  }
}

/** Mantle, spots and two sleepy eyes. The neck melts into the arms, so it has no gap there. */
function drawHead(ctx: Ctx, octopus: Octopus, gap: number, bg: string, ink: string) {
  const { color, under, rand } = octopus;
  const unit = octopus.size * 0.168;
  const mantle = () => {
    ctx.moveTo(-0.66, 0.42);
    ctx.bezierCurveTo(-0.5, 0.1, -0.62, -0.12, -0.8, -0.42);
    ctx.bezierCurveTo(-1.2, -1.05, -0.82, -2.02, 0.08, -2.04);
    ctx.bezierCurveTo(0.96, -2.02, 1.2, -1.05, 0.8, -0.42);
    ctx.bezierCurveTo(0.62, -0.12, 0.5, 0.1, 0.66, 0.42);
  };
  ctx.save();
  ctx.translate(octopus.x, octopus.y);
  ctx.rotate(octopus.tilt);
  ctx.scale(unit, unit);
  ctx.lineJoin = 'round';
  ctx.lineCap = 'butt';
  ctx.strokeStyle = bg;
  ctx.lineWidth = (gap * 2.4) / unit;
  ctx.beginPath();
  ctx.moveTo(-0.62, -0.1);
  ctx.bezierCurveTo(-0.66, -0.2, -0.72, -0.28, -0.8, -0.42);
  ctx.bezierCurveTo(-1.2, -1.05, -0.82, -2.02, 0.08, -2.04);
  ctx.bezierCurveTo(0.96, -2.02, 1.2, -1.05, 0.8, -0.42);
  ctx.bezierCurveTo(0.72, -0.28, 0.66, -0.2, 0.62, -0.1);
  ctx.stroke();
  ctx.fillStyle = color;
  ctx.beginPath();
  mantle();
  ctx.bezierCurveTo(0.4, 0.75, -0.4, 0.75, -0.66, 0.42);
  ctx.fill();

  ctx.save();
  ctx.clip();
  ctx.fillStyle = under;
  ctx.beginPath();
  const flip = rand() < 0.5 ? -1 : 1;
  for (const [x, y, r] of [[0.42, -1.62, 0.2], [0.76, -1.2, 0.15], [0.14, -1.28, 0.12], [-0.52, -1.74, 0.13], [-0.16, -1.76, 0.07], [0.5, -0.92, 0.08], [-0.86, -1.26, 0.09]]) {
    const wobble = 0.85 + rand() * 0.3;
    ctx.moveTo(flip * x + r * wobble, y);
    ctx.arc(flip * x, y, r * wobble, 0, TAU);
  }
  ctx.fill();
  ctx.restore();

  const look = (rand() - 0.5) * 0.12;
  for (const side of [-1, 1]) {
    const x = side * 0.47;
    const y = -0.12;
    ctx.fillStyle = bg;
    ctx.beginPath();
    ctx.arc(x, y, 0.4, 0, TAU);
    ctx.fill();
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(x, y, 0.33, 0, TAU);
    ctx.fill();
    ctx.fillStyle = under;
    ctx.beginPath();
    ctx.arc(x, y, 0.26, 0.06 * Math.PI, 0.94 * Math.PI);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = contrastRatio(ink, under) > 2 ? ink : color;
    ctx.beginPath();
    ctx.ellipse(x + look, y + 0.12, 0.13, 0.075, 0, 0, TAU);
    ctx.fill();
  }
  ctx.strokeStyle = contrastingColor(color, [under, bg], 1.5);
  ctx.lineWidth = 0.07;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(-0.13, 0.34);
  ctx.quadraticCurveTo(0, 0.44, 0.13, 0.34);
  ctx.stroke();
  ctx.restore();
}

/** A plump little fish inside a circle of radius 1, swimming to the right. */
function drawFish(ctx: Ctx, color: string, detail: string) {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(0.98, 0);
  ctx.bezierCurveTo(0.6, -0.62, -0.1, -0.66, -0.5, -0.1);
  ctx.quadraticCurveTo(-0.72, -0.42, -0.98, -0.5);
  ctx.quadraticCurveTo(-0.84, 0, -0.98, 0.5);
  ctx.quadraticCurveTo(-0.72, 0.42, -0.5, 0.1);
  ctx.bezierCurveTo(-0.1, 0.66, 0.6, 0.62, 0.98, 0);
  ctx.fill();
  ctx.strokeStyle = detail;
  ctx.lineWidth = 0.13;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(0.32, -0.32);
  ctx.quadraticCurveTo(0.12, 0, 0.32, 0.32);
  ctx.moveTo(-0.08, -0.24);
  ctx.quadraticCurveTo(-0.22, 0, -0.08, 0.24);
  ctx.stroke();
  ctx.fillStyle = detail;
  ctx.beginPath();
  ctx.arc(0.62, -0.1, 0.1, 0, TAU);
  ctx.fill();
}

// scheme-mode: semantic — one foreground colour per animal, a pale tint for undersides, bg gaps
export const octopusTentacleWeave: PatternGenerator = {
  name: 'octopus-tentacle-weave',
  displayName: 'Octopus Tentacle Weave',
  description:
    'Big octopus arms curl across the picture and pass over and under each other, with pale undersides, two rows of suckers and calm sleepy heads. Sea creature, tentacles, kraken, ocean.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const armWidth = getParam(options, paramDefs, 'armWidth');
    const curl = getParam(options, paramDefs, 'curl');
    const suckers = getParam(options, paramDefs, 'suckers');
    const granularity = getParam(options, paramDefs, 'granularity');

    const unit = Math.min(width, height) / granularity;
    const reachX = width / 2 / unit;
    const reachY = height / 2 / unit;
    const gap = 0.0085;
    const place = forkPlaces(rand);
    const shift = place(0)();
    const shiftY = place(1)();

    const byLight = [bg, ...fgColors].sort((a, b) => contrastRatio(b, '#000000') - contrastRatio(a, '#000000'));
    const pale = byLight[0];
    const ink = byLight[byLight.length - 1];
    const visible = fgColors.filter((color) => contrastRatio(color, bg) >= 1.4);
    const pool = visible.length > 0 ? visible : fgColors;

    // Two margins: one for arms that reach into the picture, one for arms that cross those.
    const margin = REACH * 2;
    const arms: Arm[] = [];
    const heads: Octopus[] = [];
    const rows = Math.ceil((reachY + margin) / SPACING_Y) + 1;
    const cols = Math.ceil((reachX + margin) / SPACING_X) + 1;
    for (let row = -rows; row <= rows; row++) {
      for (let col = -cols; col <= cols; col++) {
        const random = place(2, col, row);
        const color = pool[(((col + row * 3) % pool.length) + pool.length) % pool.length];
        const octopus: Octopus = {
          id: hashPair(col, row),
          x: (col + (row & 1) * 0.5 + shift - 0.5 + (random() - 0.5) * 0.3) * SPACING_X,
          y: (row + shiftY - 0.5 + (random() - 0.5) * 0.24) * SPACING_Y,
          size: 0.78 + random() * 0.4,
          tilt: (random() - 0.5) * 0.9,
          color,
          under: lerpColor(color, contrastingColor(color, [pale, bg], 1.5), 0.72),
          rand: createRandom(Math.floor(random() * 4294967296)),
        };
        if (Math.abs(octopus.x) > reachX + margin || Math.abs(octopus.y) > reachY + margin) continue;
        heads.push(octopus);
        for (let slot = 0; slot < ARMS; slot++) {
          const stream = place(3, col, row, slot);
          arms.push(growArm(octopus, hashPair(octopus.id, slot), slot, armWidth, curl, suckers, stream));
        }
      }
    }

    const grid = new ArmGrid(arms);
    const pieces = arms
      .flatMap((arm, index) => {
        const [left, top, right, bottom] = arm.box;
        const hidden = left > reachX + 0.1 || right < -reachX - 0.1 || top > reachY + 0.1 || bottom < -reachY - 0.1;
        return hidden ? [] : cutPieces(arm, index, grid, heads, gap);
      })
      .sort((a, b) => a.level - b.level);

    // Small fish and bubbles live in the water that is left over.
    const fillers = tossLayout(rand, {
      width,
      height,
      granularity,
      gap: 0.014,
      tiers: [
        { radius: 0.036, jitter: 0.25, fill: 0.3 },
        { radius: 0.014, jitter: 0.45, fill: 0.2 },
      ],
      accept: (px, py, pr) => {
        const x = (px - width / 2) / unit;
        const y = (py - height / 2) / unit;
        const r = pr / unit;
        return (
          heads.every((head) => Math.hypot(head.x - x, head.y - 0.14 * head.size - y) > r + 0.23 * head.size) &&
          !grid.near(x, y, r + 0.012, () => true)
        );
      },
    });
    for (const { x, y, r, tier, rand: random } of fillers) {
      const color = pool[Math.floor(random() * pool.length)];
      const turn = (random() - 0.5) * 0.7;
      const facing = random() < 0.5 ? -1 : 1;
      ctx.save();
      ctx.translate(x, y);
      if (tier === 0) {
        ctx.rotate(turn);
        ctx.scale(facing * r, r);
        drawFish(ctx, color, contrastingColor(color, [pale, bg], 1.5));
      } else {
        ctx.strokeStyle = color;
        ctx.lineWidth = r * 0.34;
        ctx.beginPath();
        ctx.arc(0, 0, r * 0.8, 0, TAU);
        ctx.stroke();
      }
      ctx.restore();
    }

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    for (const piece of pieces) drawPiece(ctx, piece, gap, bg);
    for (const octopus of heads) {
      if (Math.abs(octopus.x) < reachX + 0.5 && Math.abs(octopus.y) < reachY + 0.5) drawHead(ctx, octopus, gap, bg, ink);
    }
    ctx.restore();
  },
};
