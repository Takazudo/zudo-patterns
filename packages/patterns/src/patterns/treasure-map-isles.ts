import type { ParamDef, PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import {
  contrastRatio,
  createRandom,
  getParam,
  getStaticParamKeys,
  hexToRgb,
  hslToRgb,
  lerpColor,
  randomizeDefaults,
  rgbToHex,
  rgbToHsl,
} from '@takazudo/zudo-patterns-sdk';
import {
  contrastingColor,
  forkRand,
  nearestHue,
  tossLayout,
  traceClosedPath,
  withoutColor,
  type Point,
  type Rand,
} from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'islandCount', label: 'Islands', min: 3, max: 9, step: 1, defaultValue: 5 },
  { type: 'slider', key: 'trail', label: 'Treasure Trail', min: 0.3, max: 1, step: 0.05, defaultValue: 0.75 },
  { type: 'slider', key: 'seaLife', label: 'Sea Monsters', min: 0.2, max: 1, step: 0.05, defaultValue: 0.6 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Trace = () => void;

interface Kit {
  ctx: Ctx;
  /** Pen width in pixels. */
  pen: number;
  ink: string;
  paper: string;
  /** Bones, snow, sails and eyes are light on any paper; `dark` is their counterpart. */
  bone: string;
  dark: string;
  sea: string;
  sand: string;
  leaf: string;
  rock: string;
  red: string;
  flats: string[];
}

/** A thin wash of the water colour on paper that keeps its hue instead of turning grey. */
function seaWash(water: string, paper: string): string {
  const { h, s } = rgbToHsl(...hexToRgb(water));
  const light = contrastRatio(paper, '#000000') > 7;
  return lerpColor(paper, rgbToHex(...hslToRgb(h, s < 8 ? s : Math.max(42, s * 0.8), light ? 62 : 34)), 0.55);
}

const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];

/** Flat colour printed a little off the line, as on a cheap old map. */
function flat({ ctx, pen }: Kit, trace: Trace, color: string) {
  ctx.save();
  ctx.translate(pen * 0.7, pen * 0.85);
  ctx.beginPath();
  trace();
  ctx.fillStyle = color;
  ctx.fill();
  ctx.restore();
}

/** A pen line gone over twice, so its weight is never quite even. */
function line({ ctx, pen, ink }: Kit, trace: Trace, weight = 1) {
  ctx.strokeStyle = ink;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.lineWidth = pen * weight;
  ctx.beginPath();
  trace();
  ctx.stroke();
  ctx.save();
  ctx.translate(pen * 0.35 * weight, -pen * 0.3 * weight);
  ctx.lineWidth = pen * 0.55 * weight;
  ctx.beginPath();
  trace();
  ctx.stroke();
  ctx.restore();
}

/** Hide what is behind, then colour and outline. */
function shape(kit: Kit, trace: Trace, color: string, weight = 1) {
  kit.ctx.beginPath();
  trace();
  kit.ctx.fillStyle = kit.paper;
  kit.ctx.fill();
  flat(kit, trace, color);
  line(kit, trace, weight);
}

function polygon(ctx: Ctx, points: readonly (readonly [number, number])[], close = true) {
  points.forEach(([x, y], i) => (i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
  if (close) ctx.closePath();
}

/** Both edges of a tapering band along a curve. */
function band(curve: readonly Point[], width: (t: number) => number): Point[] {
  const sides = curve.map((p, i) => {
    const [a, b] = [curve[Math.max(0, i - 1)], curve[Math.min(curve.length - 1, i + 1)]];
    const length = Math.hypot(b.x - a.x, b.y - a.y) || 1;
    const half = width(i / (curve.length - 1)) / 2;
    const [nx, ny] = [(-(b.y - a.y) / length) * half, ((b.x - a.x) / length) * half];
    return [{ x: p.x + nx, y: p.y + ny }, { x: p.x - nx, y: p.y - ny }];
  });
  return [...sides.map(([left]) => left), ...sides.map(([, right]) => right).reverse()];
}

function spline(knots: readonly Point[], perSegment: number): Point[] {
  const result: Point[] = [];
  for (let i = 0; i < knots.length - 1; i++) {
    const [a, b, c, d] = [knots[Math.max(0, i - 1)], knots[i], knots[i + 1], knots[Math.min(knots.length - 1, i + 2)]];
    for (let k = 0; k < perSegment; k++) {
      const t = k / perSegment;
      const at = (p: number, q: number, r: number, s: number) =>
        0.5 * (2 * q + (r - p) * t + (2 * p - 5 * q + 4 * r - s) * t * t + (3 * q - p - 3 * r + s) * t * t * t);
      result.push({ x: at(a.x, b.x, c.x, d.x), y: at(a.y, b.y, c.y, d.y) });
    }
  }
  result.push(knots[knots.length - 1]);
  return result;
}

/** Little scallops of water in front of something that floats. */
function ripples(kit: Kit, x: number, y: number, width: number, s: number) {
  const { ctx } = kit;
  const count = Math.max(2, Math.round(width / (s * 0.2)));
  line(kit, () => {
    for (let i = 0; i < count; i++) {
      const at = x - width / 2 + (i / count) * width;
      ctx.moveTo(at, y);
      ctx.quadraticCurveTo(at + width / count / 2, y + s * 0.085, at + width / count, y);
    }
    ctx.moveTo(x - width * 0.3, y + s * 0.13);
    ctx.quadraticCurveTo(x - width * 0.2, y + s * 0.19, x - width * 0.1, y + s * 0.13);
    ctx.moveTo(x + width * 0.08, y + s * 0.13);
    ctx.quadraticCurveTo(x + width * 0.18, y + s * 0.19, x + width * 0.28, y + s * 0.13);
  }, 0.8);
}

function drawPalm(kit: Kit, x: number, y: number, s: number, rand: Rand) {
  const { ctx } = kit;
  const [lean, tall] = [(rand() - 0.5) * 0.9, 0.85 + rand() * 0.35];
  const [tx, ty] = [x + lean * s * 0.55, y - s * tall];
  const trunk = spline([{ x, y }, { x: x + lean * s * 0.12, y: y - s * tall * 0.5 }, { x: tx, y: ty }], 5);
  shape(kit, () => traceClosedPath(ctx, band(trunk, (t) => s * (0.13 - t * 0.05)), false), kit.rock, 0.7);
  const leaves = [-2.95, -2.35, -1.6, -0.85, -0.2, 0.25, 2.9];
  for (const base of leaves) {
    const angle = base + (rand() - 0.5) * 0.25;
    const long = s * (0.5 + rand() * 0.12);
    const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
    const end = { x: tx + cos * long, y: ty + sin * long * 0.75 + s * 0.2 };
    const lift = { x: tx + cos * long * 0.6, y: ty + sin * long * 0.8 - s * 0.14 };
    shape(kit, () => {
      ctx.moveTo(tx, ty);
      ctx.quadraticCurveTo(lift.x, lift.y - s * 0.03, end.x, end.y);
      ctx.quadraticCurveTo(lift.x - cos * s * 0.04, lift.y + s * 0.2, tx, ty);
      ctx.closePath();
    }, kit.leaf, 0.7);
  }
}

function drawTree(kit: Kit, x: number, y: number, s: number) {
  const { ctx } = kit;
  line(kit, () => {
    ctx.moveTo(x, y);
    ctx.lineTo(x, y - s * 0.4);
  }, 0.9);
  shape(kit, () => {
    ctx.moveTo(x - s * 0.42, y - s * 0.4);
    ctx.bezierCurveTo(x - s * 0.62, y - s * 0.85, x - s * 0.2, y - s * 1.12, x, y - s * 1.08);
    ctx.bezierCurveTo(x + s * 0.3, y - s * 1.15, x + s * 0.62, y - s * 0.8, x + s * 0.42, y - s * 0.4);
    ctx.quadraticCurveTo(x + s * 0.2, y - s * 0.26, x, y - s * 0.36);
    ctx.quadraticCurveTo(x - s * 0.2, y - s * 0.26, x - s * 0.42, y - s * 0.4);
    ctx.closePath();
  }, kit.leaf, 0.7);
}

/** A row of peaks, highest in the middle, with pen shading on the lee side. */
function drawMountains(kit: Kit, x: number, y: number, s: number, rand: Rand) {
  const { ctx } = kit;
  const volcano = rand() < 0.35;
  const peaks = [
    { dx: -0.62, h: 0.62 + rand() * 0.2 },
    { dx: 0.6, h: 0.55 + rand() * 0.25 },
    { dx: 0, h: 1.12 + rand() * 0.2 },
  ];
  peaks.forEach(({ dx, h }, index) => {
    const [px, w, top] = [x + dx * s, s * (0.36 + h * 0.3), y - h * s];
    const crater = volcano && index === 2;
    const [r1, r2, r3] = [rand() * 0.1, rand() * 0.1, rand() * 0.1];
    const outline = () => {
      ctx.moveTo(px - w, y);
      ctx.quadraticCurveTo(px - w * (0.62 + r1), y - h * s * 0.32, px - w * 0.42, y - h * s * (0.52 + r2));
      if (crater) {
        ctx.lineTo(px - w * 0.2, top + s * 0.05);
        ctx.quadraticCurveTo(px, top + s * 0.17, px + w * 0.2, top + s * 0.03);
      } else {
        ctx.lineTo(px - w * 0.02, top);
      }
      ctx.lineTo(px + w * (0.36 + r3), y - h * s * 0.55);
      ctx.quadraticCurveTo(px + w * 0.6, y - h * s * 0.3, px + w, y);
      ctx.closePath();
    };
    if (crater) {
      shape(kit, () => {
        ctx.moveTo(px - s * 0.06, top + s * 0.08);
        ctx.bezierCurveTo(px - s * 0.3, top - s * 0.18, px + s * 0.02, top - s * 0.3, px + s * 0.1, top - s * 0.42);
        ctx.bezierCurveTo(px + s * 0.42, top - s * 0.62, px + s * 0.62, top - s * 0.22, px + s * 0.36, top - s * 0.18);
        ctx.bezierCurveTo(px + s * 0.3, top - s * 0.02, px + s * 0.14, top - s * 0.04, px + s * 0.08, top + s * 0.08);
        ctx.closePath();
      }, kit.paper, 0.8);
    }
    shape(kit, outline, kit.rock);
    if (!crater) {
      // Snow, with a jagged lower edge.
      shape(kit, () => polygon(ctx, [
        [px - w * 0.02, top],
        [px + w * 0.26, y - h * s * 0.68],
        [px + w * 0.12, y - h * s * 0.72],
        [px + w * 0.02, y - h * s * 0.6],
        [px - w * 0.1, y - h * s * 0.74],
        [px - w * 0.24, y - h * s * 0.7],
      ]), kit.bone, 0.7);
    } else {
      shape(kit, () => {
        ctx.moveTo(px - w * 0.18, top + s * 0.06);
        ctx.quadraticCurveTo(px, top + s * 0.17, px + w * 0.18, top + s * 0.05);
        ctx.quadraticCurveTo(px + w * 0.14, top + s * 0.3, px + w * 0.08, top + s * 0.48);
        ctx.quadraticCurveTo(px + w * 0.02, top + s * 0.3, px - w * 0.03, top + s * 0.34);
        ctx.quadraticCurveTo(px - w * 0.08, top + s * 0.24, px - w * 0.18, top + s * 0.06);
        ctx.closePath();
      }, kit.red, 0.7);
    }
    line(kit, () => {
      for (let i = 0; i < 4; i++) {
        const t = 0.32 + i * 0.17;
        ctx.moveTo(px + w * (0.16 + t * 0.36), y - h * s * (0.72 - t * 0.74));
        ctx.lineTo(px + w * (0.1 + t * 0.26), y - h * s * (0.42 - t * 0.46));
      }
    }, 0.65);
  });
}

function drawHut(kit: Kit, x: number, y: number, s: number, roof: string) {
  const { ctx } = kit;
  shape(kit, () => polygon(ctx, [[x - s * 0.38, y], [x - s * 0.34, y - s * 0.42], [x + s * 0.34, y - s * 0.42], [x + s * 0.38, y]]), kit.paper, 0.8);
  shape(kit, () => polygon(ctx, [[x - s * 0.12, y], [x - s * 0.1, y - s * 0.3], [x + s * 0.1, y - s * 0.3], [x + s * 0.12, y]]), kit.ink, 0.6);
  shape(kit, () => {
    ctx.moveTo(x - s * 0.56, y - s * 0.36);
    ctx.quadraticCurveTo(x - s * 0.2, y - s * 0.62, x, y - s * 0.98);
    ctx.quadraticCurveTo(x + s * 0.2, y - s * 0.62, x + s * 0.56, y - s * 0.36);
    ctx.quadraticCurveTo(x, y - s * 0.46, x - s * 0.56, y - s * 0.36);
    ctx.closePath();
  }, roof, 0.9);
}

/** A cliff that looks like a skull. */
function drawSkullRock(kit: Kit, x: number, y: number, s: number) {
  const { ctx } = kit;
  shape(kit, () => {
    ctx.moveTo(x - s * 0.36, y);
    ctx.lineTo(x - s * 0.34, y - s * 0.3);
    ctx.bezierCurveTo(x - s * 0.78, y - s * 0.42, x - s * 0.7, y - s * 1.22, x - s * 0.02, y - s * 1.22);
    ctx.bezierCurveTo(x + s * 0.72, y - s * 1.22, x + s * 0.76, y - s * 0.42, x + s * 0.34, y - s * 0.3);
    ctx.lineTo(x + s * 0.36, y);
    ctx.closePath();
  }, kit.bone);
  ctx.fillStyle = kit.dark;
  for (const side of [-1, 1]) {
    ctx.beginPath();
    ctx.ellipse(x + side * s * 0.26, y - s * 0.66, s * 0.17, s * 0.2, side * -0.3, 0, TAU);
    ctx.fill();
  }
  ctx.beginPath();
  polygon(ctx, [[x, y - s * 0.52], [x - s * 0.08, y - s * 0.35], [x + s * 0.08, y - s * 0.35]]);
  ctx.fill();
  ctx.strokeStyle = kit.dark;
  ctx.lineWidth = kit.pen * 0.9;
  ctx.beginPath();
  for (const dx of [-0.14, 0, 0.14]) {
    ctx.moveTo(x + dx * s, y - kit.pen);
    ctx.lineTo(x + dx * s, y - s * 0.2);
  }
  ctx.stroke();
}

function drawShip(kit: Kit, s: number, rand: Rand) {
  const { ctx } = kit;
  const [hullRoll, sailRoll, flagRoll] = [rand(), rand(), rand()];
  const hull = pick(kit.flats, hullRoll);
  const sail = pick(withoutColor(kit.flats, hull), sailRoll);
  const striped = flagRoll < 0.6;
  ctx.save();
  ctx.rotate(-0.05);
  line(kit, () => {
    for (const [x, top] of [[-0.42, -0.98], [0.04, -1.24], [0.46, -0.94]]) {
      ctx.moveTo(x * s, -s * 0.12);
      ctx.lineTo(x * s, top * s);
    }
    ctx.moveTo(s * 0.62, -s * 0.24);
    ctx.lineTo(s * 1.06, -s * 0.52);
  }, 1.4);
  for (const [x, top, w, h] of [
    [-0.42, -0.94, 0.3, 0.32], [-0.42, -0.56, 0.38, 0.32],
    [0.46, -0.9, 0.28, 0.3], [0.46, -0.54, 0.34, 0.3],
    [0.04, -1.2, 0.34, 0.4], [0.04, -0.74, 0.46, 0.44],
  ]) {
    const trace = () => {
      ctx.moveTo((x - w / 2) * s, top * s);
      ctx.quadraticCurveTo(x * s, (top + 0.045) * s, (x + w / 2) * s, top * s);
      ctx.quadraticCurveTo((x + w * 0.86) * s, (top + h * 0.55) * s, (x + w * 0.56) * s, (top + h) * s);
      ctx.quadraticCurveTo((x + 0.05) * s, (top + h * 0.78) * s, (x - w * 0.5) * s, (top + h) * s);
      ctx.quadraticCurveTo((x - w * 0.18) * s, (top + h * 0.5) * s, (x - w / 2) * s, top * s);
      ctx.closePath();
    };
    shape(kit, trace, kit.bone);
    if (striped) {
      ctx.save();
      ctx.beginPath();
      trace();
      ctx.clip();
      ctx.fillStyle = sail;
      for (let i = 0; i < 3; i++) ctx.fillRect((x - w * 0.42 + i * w * 0.46) * s, top * s, w * 0.23 * s, h * s);
      ctx.restore();
      line(kit, trace);
    } else {
      flat(kit, trace, sail);
      line(kit, trace);
    }
  }
  for (const [x, top] of [[-0.42, -0.98], [0.04, -1.24], [0.46, -0.94]]) {
    shape(kit, () => {
      ctx.moveTo(x * s, top * s);
      ctx.quadraticCurveTo((x + 0.1) * s, (top - 0.12) * s, (x + 0.26) * s, (top - 0.03) * s);
      ctx.quadraticCurveTo((x + 0.12) * s, (top + 0.02) * s, x * s, (top + 0.09) * s);
      ctx.closePath();
    }, x === 0.04 ? kit.ink : kit.red, 0.7);
  }
  shape(kit, () => {
    ctx.moveTo(-s * 0.84, -s * 0.44);
    ctx.lineTo(-s * 0.52, -s * 0.42);
    ctx.lineTo(-s * 0.5, -s * 0.22);
    ctx.quadraticCurveTo(0, -s * 0.12, s * 0.42, -s * 0.2);
    ctx.lineTo(s * 0.48, -s * 0.3);
    ctx.lineTo(s * 0.8, -s * 0.36);
    ctx.quadraticCurveTo(s * 0.72, s * 0.06, s * 0.46, s * 0.17);
    ctx.lineTo(-s * 0.56, s * 0.17);
    ctx.quadraticCurveTo(-s * 0.76, -s * 0.04, -s * 0.84, -s * 0.44);
    ctx.closePath();
  }, hull);
  line(kit, () => {
    ctx.moveTo(-s * 0.76, -s * 0.16);
    ctx.quadraticCurveTo(0, -s * 0.02, s * 0.7, -s * 0.16);
  }, 0.8);
  ctx.fillStyle = kit.ink;
  ctx.beginPath();
  for (const x of [-0.42, -0.2, 0.02, 0.24]) ctx.rect(x * s, s * 0.005, s * 0.085, s * 0.075);
  ctx.fill();
  ctx.restore();
  ripples(kit, 0, s * 0.16, s * 1.7, s);
}

function drawSerpent(kit: Kit, s: number, rand: Rand) {
  const { ctx } = kit;
  const skin = pick(kit.flats, rand());
  const belly = kit.bone;
  const spikes = (x: number, y: number, r: number) => {
    for (let i = 0; i < 4; i++) {
      const angle = Math.PI * (1.2 + i * 0.2);
      const at = (away: number, turn: number): [number, number] => [x + Math.cos(angle + turn) * r * away, y + Math.sin(angle + turn) * r * away];
      shape(kit, () => polygon(ctx, [at(0.94, -0.16), at(1.42, 0.12), at(0.94, 0.2)]), kit.red, 0.7);
    }
  };
  for (const [x, r] of [[0.76, 0.17], [0.34, 0.25], [-0.14, 0.31]]) {
    spikes(x * s, 0, r * s);
    shape(kit, () => {
      ctx.arc(x * s, 0, r * s, Math.PI, 0);
      ctx.lineTo((x + r * 0.42) * s, 0);
      ctx.arc(x * s, 0, r * 0.42 * s, 0, Math.PI, true);
      ctx.closePath();
    }, skin);
    line(kit, () => {
      for (let i = 0; i < 4; i++) {
        const angle = Math.PI * (1.16 + i * 0.22);
        ctx.moveTo(x * s + Math.cos(angle) * r * 0.52 * s, Math.sin(angle) * r * 0.52 * s);
        ctx.lineTo(x * s + Math.cos(angle) * r * 0.72 * s, Math.sin(angle) * r * 0.72 * s);
      }
    }, 0.7);
  }
  const tail = spline([{ x: 0.98 * s, y: 0.02 * s }, { x: 1.04 * s, y: -0.18 * s }, { x: 1.16 * s, y: -0.3 * s }], 6);
  shape(kit, () => traceClosedPath(ctx, band(tail, (t) => s * 0.1 * (1 - t * 0.55)), false), skin, 0.8);
  shape(kit, () => polygon(ctx, [[1.13 * s, -0.27 * s], [1.36 * s, -0.4 * s], [1.22 * s, -0.42 * s], [1.16 * s, -0.56 * s]]), kit.red, 0.8);

  const neck = spline([{ x: -0.5 * s, y: 0.03 * s }, { x: -0.6 * s, y: -0.3 * s }, { x: -0.5 * s, y: -0.6 * s }, { x: -0.62 * s, y: -0.86 * s }], 8);
  for (const i of [7, 12, 17]) {
    const p = neck[i];
    shape(kit, () => polygon(ctx, [[p.x + s * 0.08, p.y - s * 0.07], [p.x + s * 0.26, p.y - s * 0.1], [p.x + s * 0.08, p.y + s * 0.08]]), kit.red, 0.7);
  }
  shape(kit, () => traceClosedPath(ctx, band(neck, (t) => s * (0.27 - t * 0.07)), false), skin);
  line(kit, () => {
    for (let i = 3; i < neck.length - 5; i += 3) {
      ctx.moveTo(neck[i].x - s * 0.1, neck[i].y);
      ctx.lineTo(neck[i].x - s * 0.01, neck[i].y + s * 0.02);
    }
  }, 0.7);
  // Head with an open jaw, facing left.
  const [hx, hy] = [-0.66 * s, -0.94 * s];
  shape(kit, () => polygon(ctx, [[hx + s * 0.1, hy - s * 0.12], [hx + s * 0.34, hy - s * 0.3], [hx + s * 0.27, hy - s * 0.04], [hx + s * 0.36, hy + s * 0.08], [hx + s * 0.1, hy + s * 0.1]]), kit.red, 0.8);
  line(kit, () => {
    ctx.moveTo(hx - s * 0.2, hy + s * 0.07);
    ctx.quadraticCurveTo(hx - s * 0.4, hy + s * 0.03, hx - s * 0.5, hy + s * 0.12);
    ctx.moveTo(hx - s * 0.42, hy + s * 0.065);
    ctx.lineTo(hx - s * 0.52, hy + s * 0.03);
  }, 0.9);
  shape(kit, () => {
    ctx.moveTo(hx + s * 0.16, hy + s * 0.12);
    ctx.quadraticCurveTo(hx + s * 0.24, hy - s * 0.2, hx - s * 0.04, hy - s * 0.2);
    ctx.quadraticCurveTo(hx - s * 0.18, hy - s * 0.18, hx - s * 0.42, hy - s * 0.06);
    ctx.quadraticCurveTo(hx - s * 0.47, hy + s * 0.01, hx - s * 0.38, hy + s * 0.02);
    ctx.lineTo(hx - s * 0.12, hy + s * 0.05);
    ctx.lineTo(hx - s * 0.32, hy + s * 0.17);
    ctx.quadraticCurveTo(hx - s * 0.1, hy + s * 0.25, hx + s * 0.16, hy + s * 0.12);
    ctx.closePath();
  }, skin);
  ctx.fillStyle = belly;
  ctx.beginPath();
  ctx.arc(hx - s * 0.02, hy - s * 0.09, s * 0.055, 0, TAU);
  ctx.fill();
  ctx.fillStyle = kit.dark;
  ctx.beginPath();
  ctx.arc(hx - s * 0.03, hy - s * 0.085, s * 0.028, 0, TAU);
  ctx.fill();
  ripples(kit, 0.2 * s, s * 0.03, s * 1.75, s);
}

function drawKraken(kit: Kit, s: number, rand: Rand) {
  const { ctx } = kit;
  const skin = pick(kit.flats, rand());
  const arms = [[-0.72, 0.62, -1], [0.74, 0.7, 1], [-0.34, 1.02, -1], [0.36, 1.1, 1]] as const;
  for (const [x, tall, side] of arms) {
    const curl = s * (0.15 + rand() * 0.05);
    const [bx, top] = [x * s, -tall * s];
    const knots: Point[] = [{ x: bx * 0.8, y: s * 0.05 }, { x: bx * 0.94 - side * s * 0.05, y: top * 0.45 }, { x: bx + side * s * 0.02, y: top * 0.8 }];
    for (let i = 0; i <= 6; i++) {
      const angle = Math.PI + (i / 6) * Math.PI * 1.7;
      const r = curl * (1 - i * 0.1);
      knots.push({ x: bx + side * (curl + Math.cos(angle) * r), y: top * 0.88 + Math.sin(angle) * r });
    }
    const arm = spline(knots, 5);
    shape(kit, () => traceClosedPath(ctx, band(arm, (t) => s * (0.23 - t * 0.17)), false), skin);
    ctx.strokeStyle = kit.ink;
    ctx.lineWidth = kit.pen * 0.6;
    ctx.fillStyle = kit.paper;
    for (let i = 3; i < arm.length - 8; i += 4) {
      const t = i / (arm.length - 1);
      ctx.beginPath();
      ctx.arc(arm[i].x + side * s * 0.05 * (1 - t), arm[i].y, s * 0.036 * (1.1 - t * 0.6), 0, TAU);
      ctx.fill();
      ctx.stroke();
    }
  }
  shape(kit, () => {
    ctx.moveTo(-s * 0.32, s * 0.04);
    ctx.bezierCurveTo(-s * 0.4, -s * 0.6, s * 0.4, -s * 0.6, s * 0.32, s * 0.04);
    ctx.closePath();
  }, skin);
  for (const side of [-1, 1]) {
    ctx.fillStyle = kit.paper;
    ctx.beginPath();
    ctx.ellipse(side * s * 0.13, -s * 0.17, s * 0.075, s * 0.09, 0, 0, TAU);
    ctx.fill();
    ctx.fillStyle = kit.dark;
    ctx.beginPath();
    ctx.arc(side * s * 0.12, -s * 0.15, s * 0.04, 0, TAU);
    ctx.fill();
  }
  line(kit, () => {
    ctx.moveTo(-s * 0.23, -s * 0.32);
    ctx.lineTo(-s * 0.06, -s * 0.25);
    ctx.moveTo(s * 0.23, -s * 0.32);
    ctx.lineTo(s * 0.06, -s * 0.25);
  });
  ripples(kit, 0, s * 0.05, s * 1.9, s);
}

function drawWhale(kit: Kit, s: number, rand: Rand) {
  const { ctx } = kit;
  const skin = pick(kit.flats, rand());
  shape(kit, () => {
    ctx.moveTo(s * 0.62, s * 0.04);
    ctx.bezierCurveTo(s * 0.7, -s * 0.2, s * 0.84, -s * 0.36, s * 0.86, -s * 0.52);
    ctx.bezierCurveTo(s * 0.6, -s * 0.5, s * 0.56, -s * 0.68, s * 0.6, -s * 0.78);
    ctx.bezierCurveTo(s * 0.8, -s * 0.8, s * 0.92, -s * 0.72, s * 0.97, -s * 0.6);
    ctx.bezierCurveTo(s * 1.06, -s * 0.72, s * 1.22, -s * 0.76, s * 1.36, -s * 0.68);
    ctx.bezierCurveTo(s * 1.34, -s * 0.52, s * 1.2, -s * 0.44, s * 1.06, -s * 0.48);
    ctx.bezierCurveTo(s * 1.04, -s * 0.24, s * 0.96, -s * 0.1, s * 0.92, s * 0.04);
    ctx.closePath();
  }, skin);
  shape(kit, () => {
    ctx.moveTo(-s * 0.96, s * 0.04);
    ctx.bezierCurveTo(-s * 1.06, -s * 0.62, -s * 0.5, -s * 0.72, -s * 0.2, -s * 0.62);
    ctx.bezierCurveTo(s * 0.16, -s * 0.5, s * 0.42, -s * 0.24, s * 0.48, s * 0.04);
    ctx.closePath();
  }, skin);
  line(kit, () => {
    ctx.moveTo(-s * 0.95, -s * 0.14);
    ctx.quadraticCurveTo(-s * 0.7, -s * 0.08, -s * 0.52, -s * 0.2);
    for (let i = 0; i < 4; i++) {
      ctx.moveTo(-s * (0.84 - i * 0.13), -s * 0.02);
      ctx.lineTo(-s * (0.82 - i * 0.13), s * 0.03);
    }
    // Spout.
    ctx.moveTo(-s * 0.5, -s * 0.7);
    ctx.lineTo(-s * 0.5, -s * 0.9);
    ctx.quadraticCurveTo(-s * 0.56, -s * 1.1, -s * 0.78, -s * 0.96);
    ctx.moveTo(-s * 0.5, -s * 0.9);
    ctx.quadraticCurveTo(-s * 0.44, -s * 1.1, -s * 0.22, -s * 0.96);
  });
  ctx.fillStyle = kit.bone;
  ctx.beginPath();
  ctx.arc(-s * 0.46, -s * 0.3, s * 0.052, 0, TAU);
  ctx.fill();
  ctx.fillStyle = kit.dark;
  ctx.beginPath();
  ctx.arc(-s * 0.47, -s * 0.295, s * 0.028, 0, TAU);
  ctx.fill();
  ripples(kit, s * 0.02, s * 0.05, s * 2, s);
}

function drawCompass(kit: Kit, s: number, rand: Rand) {
  const { ctx } = kit;
  const [turn, colorRoll] = [(rand() - 0.5) * 0.7, rand()];
  const accent = pick(kit.flats, colorRoll);
  ctx.save();
  ctx.rotate(turn);
  shape(kit, () => ctx.arc(0, 0, s * 0.74, 0, TAU), kit.paper);
  line(kit, () => {
    ctx.arc(0, 0, s * 0.64, 0, TAU);
    for (let i = 0; i < 32; i++) {
      const angle = (i / 32) * TAU;
      ctx.moveTo(Math.cos(angle) * s * 0.64, Math.sin(angle) * s * 0.64);
      ctx.lineTo(Math.cos(angle) * s * 0.74, Math.sin(angle) * s * 0.74);
    }
  }, 0.75);
  for (const [offset, long, wide] of [[TAU / 8, 0.62, 0.15], [0, 1, 0.19]]) {
    for (let i = 0; i < 4; i++) {
      const angle = (i / 4) * TAU + offset;
      const point = (a: number, r: number): [number, number] => [Math.cos(a) * r * s, Math.sin(a) * r * s];
      const tip = point(angle, long);
      const halves = [point(angle - TAU / 8, wide), point(angle + TAU / 8, wide)];
      shape(kit, () => polygon(ctx, [[0, 0], halves[0], tip]), offset > 0 ? kit.ink : accent, 0.8);
      shape(kit, () => polygon(ctx, [[0, 0], halves[1], tip]), kit.paper, 0.8);
    }
  }
  // North carries an arrowhead instead of a letter.
  shape(kit, () => {
    ctx.moveTo(0, -s * 1.3);
    ctx.quadraticCurveTo(s * 0.05, -s * 1.1, s * 0.17, -s * 1.02);
    ctx.quadraticCurveTo(0, -s * 1.09, -s * 0.17, -s * 1.02);
    ctx.quadraticCurveTo(-s * 0.05, -s * 1.1, 0, -s * 1.3);
    ctx.closePath();
  }, kit.red);
  shape(kit, () => ctx.arc(0, 0, s * 0.075, 0, TAU), kit.red, 0.8);
  ctx.restore();
}

function drawCross(kit: Kit, x: number, y: number, s: number) {
  const { ctx } = kit;
  for (const [turn, color, grow] of [[0, kit.ink, 1.45], [0, kit.red, 1]] as const) {
    ctx.fillStyle = color;
    for (const lean of [Math.PI / 4 + 0.08, -Math.PI / 4 + 0.05]) {
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(lean + turn);
      const [w, h] = [s + (grow - 1) * s * 0.3, s * 0.2 * grow];
      ctx.beginPath();
      ctx.moveTo(-w, -h * 0.7);
      ctx.quadraticCurveTo(0, -h * 1.15, w, -h * 0.8);
      ctx.quadraticCurveTo(w * 1.06, 0, w * 0.98, h * 0.85);
      ctx.quadraticCurveTo(0, h * 0.75, -w * 0.97, h);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    }
  }
}

/** Points of a coast around (0, 0) with bays and capes. */
function makeCoast(r: number, rand: Rand): (angle: number) => number {
  const waves = ([[2, 0.13], [3, 0.12], [4, 0.08], [5, 0.07], [7, 0.045], [11, 0.022]] as const).map(
    ([k, amount]) => [k, amount * (0.5 + rand() * 0.8), rand() * TAU] as const,
  );
  return (angle) => r * (0.86 + waves.reduce((sum, [k, amount, turn]) => sum + amount * Math.cos(k * angle + turn), 0));
}

function coastPoints(coast: (angle: number) => number, add: number, count: number): Point[] {
  return Array.from({ length: count }, (_, i) => {
    const angle = (i / count) * TAU;
    const r = coast(angle) + add;
    return { x: Math.cos(angle) * r, y: Math.sin(angle) * r };
  });
}

/** Broken lines that repeat the coast further and further out. */
function hatchCoast(kit: Kit, coast: (angle: number) => number, gap: number, rings: number, rand: Rand) {
  const { ctx } = kit;
  for (let ring = 1; ring <= rings; ring++) {
    const add = gap * ring * (1 + ring * 0.08);
    let angle = rand() * TAU;
    const end = angle + TAU;
    ctx.strokeStyle = lerpColor(kit.sea, kit.ink, 0.95 - ring * 0.16);
    ctx.lineWidth = kit.pen * (0.85 - ring * 0.1);
    ctx.lineCap = 'round';
    ctx.beginPath();
    while (angle < end - 0.1) {
      const long = 0.2 + rand() * (1.1 - ring * 0.2);
      const stop = Math.min(end - 0.08, angle + long);
      const steps = Math.max(3, Math.ceil((stop - angle) / 0.06));
      for (let i = 0; i <= steps; i++) {
        const a = angle + ((stop - angle) * i) / steps;
        const r = coast(a) + add;
        if (i === 0) ctx.moveTo(Math.cos(a) * r, Math.sin(a) * r);
        else ctx.lineTo(Math.cos(a) * r, Math.sin(a) * r);
      }
      angle = stop + 0.06 + rand() * 0.08 * ring;
    }
    ctx.stroke();
  }
}

/** A big island around (0, 0) with its own little story. */
function drawIsland(kit: Kit, r: number, unit: number, trail: number, rand: Rand, coastOnly: boolean) {
  const { ctx } = kit;
  const shapeRand = forkRand(rand);
  const [landRoll, crossTurn, trailRoll, roofRoll, sightRoll, bendRoll] = Array.from({ length: 6 }, rand);
  const coast = makeCoast(r, shapeRand);
  const points = coastPoints(coast, 0, 64);
  if (coastOnly) {
    hatchCoast(kit, coast, unit * 0.0145, 4, shapeRand);
    return;
  }
  const land = landRoll < 0.6 ? kit.sand : lerpColor(kit.paper, kit.leaf, 0.42);
  shape(kit, () => traceClosedPath(ctx, points), land, 1.25);
  // Inland, a second flat tone.
  ctx.save();
  ctx.beginPath();
  traceClosedPath(ctx, points);
  ctx.clip();
  ctx.beginPath();
  traceClosedPath(ctx, coastPoints((angle) => coast(angle + 0.12) * 0.72, 0, 40));
  ctx.fillStyle = landRoll < 0.6 ? lerpColor(kit.sand, kit.leaf, 0.3) : lerpColor(kit.paper, kit.leaf, 0.62);
  ctx.fill();
  ctx.restore();

  // The treasure, and the way to it from a landing place on the other side.
  const crossAngle = crossTurn * TAU;
  const crossAway = coast(crossAngle) * 0.55;
  const cross = { x: Math.cos(crossAngle) * crossAway, y: Math.sin(crossAngle) * crossAway };
  const landing = crossAngle + Math.PI + (bendRoll - 0.5) * 1.1;
  const start = { x: Math.cos(landing) * coast(landing) * 0.94, y: Math.sin(landing) * coast(landing) * 0.94 };
  const [dx, dy] = [cross.x - start.x, cross.y - start.y];
  const sway = (bendRoll < 0.5 ? -1 : 1) * (0.12 + trail * 0.3);
  const route = spline([
    start,
    { x: start.x + dx * 0.32 - dy * sway, y: start.y + dy * 0.32 + dx * sway },
    { x: start.x + dx * 0.66 + dy * sway * 0.8, y: start.y + dy * 0.66 - dx * sway * 0.8 },
    cross,
  ], 14);
  const marked = trailRoll < trail * 1.15;
  const crossSize = unit * 0.034;

  const taken: { x: number; y: number; r: number }[] = [{ ...cross, r: crossSize * 1.5 }];
  if (marked) for (const p of route) taken.push({ ...p, r: unit * 0.014 });
  const sights: { x: number; y: number; draw: () => void }[] = [];
  const place = (size: number, tries: number, draw: (x: number, y: number, s: number, own: Rand) => void, spread = 0.78) => {
    let done = false;
    for (let i = 0; i < tries; i++) {
      const [angle, away] = [rand() * TAU, Math.sqrt(rand())];
      const own = forkRand(rand);
      if (done) continue;
      const reach = coast(angle) * spread;
      const [x, y] = [Math.cos(angle) * reach * away, Math.sin(angle) * reach * away];
      const middle = y - size * 0.45;
      const inside = [0, 1, 2, 3, 4, 5, 6, 7].every((k) => {
        const [px, py] = [x + Math.cos((k / 8) * TAU) * size * 0.8, middle + Math.sin((k / 8) * TAU) * size * 0.7];
        return Math.hypot(px, py) < coast(Math.atan2(py, px)) * 0.98;
      });
      if (!inside || taken.some((other) => Math.hypot(other.x - x, other.y - middle) < other.r + size * 0.86)) continue;
      taken.push({ x, y: middle, r: size * 0.86 });
      sights.push({ x, y, draw: () => draw(x, y, size, own) });
      done = true;
    }
  };
  place(r * 0.36, 40, (x, y, s, own) => drawMountains(kit, x, y, s * 0.72, own));
  if (sightRoll < 0.5) place(r * 0.21, 30, (x, y, s) => drawSkullRock(kit, x, y, s * 0.8));
  else place(r * 0.19, 30, (x, y, s) => drawHut(kit, x, y, s, pick(kit.flats, roofRoll)));
  const palm = unit * 0.052;
  for (let i = 0; i < 7; i++) place(palm, 12, (x, y, s, own) => drawPalm(kit, x, y, s * 1.25, own), 0.92);
  for (let i = 0; i < 12; i++) place(palm * 0.5, 8, (x, y, s) => drawTree(kit, x, y, s * 1.15), 0.9);

  if (marked) {
    const dash = unit * 0.024;
    for (const [color, wide] of [[kit.ink, 0.0125], [kit.red, 0.0075]] as const) {
      ctx.strokeStyle = color;
      ctx.lineWidth = unit * wide;
      ctx.lineCap = 'round';
      ctx.setLineDash([dash, dash * 0.95]);
      ctx.beginPath();
      route.slice(0, -4).forEach((p, i) => (i === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)));
      ctx.stroke();
    }
    ctx.setLineDash([]);
  }
  drawCross(kit, cross.x, cross.y, crossSize);
  sights.sort((a, b) => a.y - b.y).forEach((sight) => sight.draw());
}

function drawIslet(kit: Kit, r: number, unit: number, rand: Rand) {
  const { ctx } = kit;
  const own = forkRand(rand);
  const kind = rand();
  const coast = makeCoast(r * 0.72, own);
  hatchCoast(kit, coast, unit * 0.0125, 3, own);
  shape(kit, () => traceClosedPath(ctx, coastPoints(coast, 0, 36)), kit.sand, 1.1);
  if (kind < 0.2) drawSkullRock(kit, 0, r * 0.38, r * 0.72);
  else if (kind < 0.5) drawMountains(kit, 0, r * 0.32, r * 0.46, rand);
  else {
    drawPalm(kit, -r * 0.16, r * 0.26, r * 0.86, rand);
    if (kind > 0.75) drawCross(kit, r * 0.34, r * 0.28, unit * 0.02);
    else drawPalm(kit, r * 0.3, r * 0.34, r * 0.62, rand);
  }
}

// scheme-mode: semantic — bg paper, the strongest foreground as pen ink, the rest as flat map colours
export const treasureMapIsles: PatternGenerator = {
  name: 'treasure-map-isles',
  displayName: 'Treasure Map Isles',
  description:
    'A hand-drawn pirate treasure map: islands with hatched coasts, mountains and palms, dashed trails to a red X, a compass rose, tall ships, sea serpents, a kraken and whales on the waves.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const islandCount = getParam(options, paramDefs, 'islandCount');
    const trail = getParam(options, paramDefs, 'trail');
    const seaLife = getParam(options, paramDefs, 'seaLife');
    const granularity = getParam(options, paramDefs, 'granularity');
    const setting = forkRand(rand);

    const visible = fgColors.filter((color) => contrastRatio(color, bg) >= 1.3);
    const pool = visible.length > 0 ? visible : fgColors;
    const ink = pool.reduce((best, color) => (contrastRatio(color, bg) > contrastRatio(best, bg) ? color : best));
    // Flat colours keep some distance from the pen line, so outlines never sink into them.
    const under = (color: string) => (contrastRatio(color, ink) < 2.2 ? lerpColor(color, bg, 0.5) : color);
    const rest = withoutColor(pool, ink);
    const few = pool.length < 3;
    const flats = few ? [lerpColor(bg, ink, 0.45), lerpColor(bg, ink, 0.25)] : rest.map(under);
    const water = few ? ink : nearestHue(rest, 205);
    const sea = few ? lerpColor(bg, ink, 0.13) : seaWash(water, bg);
    const kit: Kit = {
      ctx,
      pen: 1,
      ink,
      paper: bg,
      bone: contrastRatio(bg, '#000000') > contrastRatio(ink, '#000000') ? bg : ink,
      dark: contrastRatio(bg, '#000000') > contrastRatio(ink, '#000000') ? ink : bg,
      sea,
      sand: few ? bg : lerpColor(bg, under(nearestHue(rest, 42)), 0.5),
      leaf: few ? flats[0] : under(nearestHue(rest, 135)),
      rock: few ? flats[1] : lerpColor(bg, under(nearestHue(rest, 18)), 0.72),
      red: few ? ink : contrastingColor(ink, [nearestHue(rest, 6), ...rest], 1.5),
      flats,
    };
    const unit = Math.min(width, height) / granularity;
    kit.pen = Math.max(0.7, unit * 0.0052);

    ctx.fillStyle = sea;
    ctx.fillRect(0, 0, width, height);
    // Creases of a map that has been folded many times.
    const fold = unit * 0.78;
    const [foldX, foldY] = [setting() * fold, setting() * fold];
    ctx.lineCap = 'butt';
    for (const [shift, color] of [[0, lerpColor(sea, ink, 0.13)], [unit * 0.005, lerpColor(sea, bg, 0.6)]] as const) {
      ctx.strokeStyle = color;
      ctx.lineWidth = unit * 0.005;
      ctx.beginPath();
      for (let i = -Math.ceil(width / fold / 2) - 1; i <= width / fold / 2 + 1; i++) {
        const x = width / 2 + i * fold + foldX + shift;
        ctx.moveTo(x, 0);
        ctx.lineTo(x, height);
      }
      for (let i = -Math.ceil(height / fold / 2) - 1; i <= height / fold / 2 + 1; i++) {
        const y = height / 2 + i * fold + foldY + shift;
        ctx.moveTo(0, y);
        ctx.lineTo(width, y);
      }
      ctx.stroke();
    }

    const radius = 0.6 / Math.sqrt(islandCount);
    const items = tossLayout(rand, {
      width,
      height,
      granularity,
      gap: 0.02,
      tiers: [
        { radius, jitter: 0.12, fill: 0.95 },
        { radius: 0.118, jitter: 0.12, fill: 0.95 },
        { radius: 0.066, jitter: 0.15, fill: 0.6 },
        { radius: 0.026, jitter: 0.25, fill: 0.62 },
      ],
    });
    for (const { x, y, r, tier, rand: own } of items) {
      if (tier !== 3) continue;
      const [kind, long] = [own(), 0.8 + own() * 0.4];
      ctx.save();
      ctx.translate(x, y);
      line(kit, () => {
        const w = r * 0.42 * long;
        if (kind < 0.55) {
          ctx.moveTo(-w * 2, 0);
          ctx.quadraticCurveTo(-w, r * 0.6, 0, 0);
          ctx.quadraticCurveTo(w, r * 0.6, w * 2, 0);
        } else {
          for (const [dx, dy] of [[-0.5, 0], [0.35, 0.42]]) {
            ctx.moveTo(-w + dx * r, dy * r);
            ctx.quadraticCurveTo(dx * r, dy * r + r * 0.42, w + dx * r, dy * r);
          }
        }
      }, 0.85);
      ctx.restore();
    }
    // The hatched water comes first, so it never runs over a neighbour's land.
    const tales = items.filter((item) => item.tier === 0).map((item) => ({ ...item, seed: Math.floor(item.rand() * 4294967296) }));
    for (const coastOnly of [true, false]) {
      for (const { x, y, r, seed } of tales) {
        ctx.save();
        ctx.translate(x, y);
        drawIsland(kit, r * 0.9, unit, trail, createRandom(seed), coastOnly);
        ctx.restore();
      }
    }
    for (const { x, y, r, tier, rand: own } of items) {
      if (tier !== 1 && tier !== 2) continue;
      const [kind, flip, monster] = [own(), own() < 0.5 ? -1 : 1, own()];
      ctx.save();
      ctx.translate(x, y);
      if (tier === 1) {
        if (monster < seaLife * 0.9) {
          const size = r * (0.86 + seaLife * 0.26);
          ctx.scale(flip, 1);
          ctx.translate(0, r * 0.42);
          if (kind < 0.45) drawSerpent(kit, size * 0.78, own);
          else if (kind < 0.75) drawKraken(kit, size * 0.85, own);
          else drawWhale(kit, size * 0.7, own);
        } else if (kind < 0.27) {
          drawCompass(kit, r * 0.86, own);
        } else if (kind < 0.74) {
          ctx.scale(flip, 1);
          ctx.translate(0, r * 0.5);
          drawShip(kit, r * 0.94, own);
        } else {
          drawIslet(kit, r * 0.95, unit, own);
        }
      } else if (monster < seaLife * 0.85) {
        // A fin cuts the surface.
        ctx.scale(flip, 1);
        ctx.translate(0, r * 0.3);
        shape(kit, () => {
          ctx.moveTo(-r * 0.4, 0);
          ctx.quadraticCurveTo(-r * 0.1, -r * 0.75, r * 0.46, -r * 0.85);
          ctx.quadraticCurveTo(r * 0.2, -r * 0.4, r * 0.4, 0);
          ctx.closePath();
        }, pick(kit.flats, kind));
        ripples(kit, 0, r * 0.03, r * 1.7, r);
      } else {
        drawIslet(kit, r * 0.95, unit, own);
      }
      ctx.restore();
    }
  },
};
