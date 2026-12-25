import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getParam, getStaticParamKeys, hexToRgb, hslToRgb, lerpColor, randomizeDefaults, rgbToHex, rgbToHsl, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, nearestHue, pictureTest, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'pieceSize', label: 'Piece Size', min: 0.75, max: 1.4, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'solved', label: 'Solved', min: 0.2, max: 0.8, step: 0.05, defaultValue: 0.45 },
  { type: 'slider', key: 'scatter', label: 'Scatter (tidy to wild)', min: 0.2, max: 1, step: 0.05, defaultValue: 0.8 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
/** One puzzle with the table around it, in shares of the canvas's short side. */
const CELL_X = 1.62;
const CELL_Y = 0.99;
const PUZZLE_W = 1.04;
const PUZZLE_H = 0.74;
const PIECE = 0.118;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];

const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);

interface Look {
  ink: string;
  pale: string;
  /** Open air: the palette's blue, but never grey or dark */
  air: string;
  sky: string;
  leaf: string;
  sun: string;
  roof: string;
  brights: string[];
  card: string;
}

function airOf(blue: string, pale: string): string {
  const { h, s } = rgbToHsl(...hexToRgb(blue));
  return lerpColor(rgbToHex(...hslToRgb(h, s < 12 ? s : Math.max(s * 0.8, 48), 66)), pale, 0.08);
}

// ── The picture on the puzzle ───────────────────────────────────────────────

interface Shape {
  color: string;
  box: readonly [number, number, number, number];
  trace: (ctx: Ctx) => void;
}

/** A landscape as a list of flat shapes, so a loose piece draws only what lies on it. */
class Scene {
  private shapes: Shape[] = [];
  private add(color: string, points: readonly Dot[], trace: (ctx: Ctx) => void) {
    const xs = points.map(([x]) => x);
    const ys = points.map(([, y]) => y);
    this.shapes.push({ color, trace, box: [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)] });
  }
  rect(color: string, x: number, y: number, w: number, h: number) {
    this.add(color, [[x, y], [x + w, y + h]], (ctx) => ctx.rect(x, y, w, h));
  }
  disc(color: string, x: number, y: number, rx: number, ry = rx) {
    this.add(color, [[x - rx, y - ry], [x + rx, y + ry]], (ctx) => ctx.ellipse(x, y, rx, ry, 0, 0, TAU));
  }
  poly(color: string, points: readonly Dot[]) {
    this.add(color, points, (ctx) => points.forEach((point) => ctx.lineTo(...point)));
  }
  /** Ground whose upper edge runs smoothly through `points`. */
  land(color: string, points: readonly Dot[], bottom = 1.02) {
    this.add(color, [...points, [points[0][0], bottom]], (ctx) => {
      ctx.moveTo(...points[0]);
      for (let i = 0; i < points.length - 1; i++) {
        const [a, b, c, d] = [points[Math.max(0, i - 1)], points[i], points[i + 1], points[Math.min(points.length - 1, i + 2)]];
        ctx.bezierCurveTo(b[0] + (c[0] - a[0]) / 6, b[1] + (c[1] - a[1]) / 6, c[0] - (d[0] - b[0]) / 6, c[1] - (d[1] - b[1]) / 6, c[0], c[1]);
      }
      ctx.lineTo(points[points.length - 1][0], bottom);
      ctx.lineTo(points[0][0], bottom);
    });
  }
  draw(ctx: Ctx, [x0, y0, x1, y1]: readonly [number, number, number, number] = [-9, -9, 9, 9]) {
    for (const { color, box, trace } of this.shapes) {
      if (box[0] > x1 || box[2] < x0 || box[1] > y1 || box[3] < y0) continue;
      ctx.fillStyle = color;
      ctx.beginPath();
      trace(ctx);
      ctx.fill();
    }
  }
}

function cloud(scene: Scene, color: string, x: number, y: number, s: number) {
  scene.disc(color, x, y, 0.09 * s, 0.05 * s);
  scene.disc(color, x - 0.09 * s, y + 0.02 * s, 0.07 * s, 0.032 * s);
  scene.disc(color, x + 0.1 * s, y + 0.018 * s, 0.075 * s, 0.035 * s);
  scene.disc(color, x + 0.03 * s, y - 0.025 * s, 0.055 * s, 0.045 * s);
}

function balloon(scene: Scene, look: Look, x: number, y: number, s: number, color: string, stripe: string) {
  scene.poly(look.ink, [[x - 0.045 * s, y + 0.06 * s], [x + 0.045 * s, y + 0.06 * s], [x + 0.02 * s, y + 0.15 * s], [x - 0.02 * s, y + 0.15 * s]]);
  scene.disc(color, x, y, 0.09 * s, 0.1 * s);
  scene.disc(stripe, x, y, 0.052 * s, 0.1 * s);
  scene.disc(color, x, y, 0.02 * s, 0.1 * s);
  scene.poly(color, [[x - 0.066 * s, y + 0.066 * s], [x + 0.066 * s, y + 0.066 * s], [x + 0.022 * s, y + 0.125 * s], [x - 0.022 * s, y + 0.125 * s]]);
  scene.rect(look.sun, x - 0.024 * s, y + 0.145 * s, 0.048 * s, 0.035 * s);
}

function skyAndSun(scene: Scene, look: Look, sunX: number, sunY: number) {
  const { air: sky, pale, sun } = look;
  scene.rect(sky, -0.02, -0.02, 1.45, 1.04);
  scene.land(lerpColor(sky, pale, 0.3), [[-0.02, 0.16], [0.4, 0.2], [0.9, 0.13], [1.43, 0.19]]);
  scene.land(lerpColor(sky, pale, 0.58), [[-0.02, 0.34], [0.5, 0.3], [1, 0.36], [1.43, 0.31]]);
  scene.disc(lerpColor(sun, lerpColor(sky, pale, 0.6), 0.6), sunX, sunY, 0.17);
  scene.disc(sun, sunX, sunY, 0.115);
}

function windmillFields(look: Look, random: Rand): Scene {
  const scene = new Scene();
  const { ink, pale, leaf, brights, roof, sky } = look;
  const [sunX, shift] = [0.95 + random() * 0.25, random() * 0.1];
  skyAndSun(scene, look, sunX, 0.22);
  cloud(scene, pale, 0.18, 0.13, 1.1);
  cloud(scene, pale, 0.78, 0.3, 0.9);
  balloon(scene, look, 0.7, 0.13, 0.8, pick(brights, random()), pale);
  scene.land(lerpColor(leaf, pale, 0.5), [[-0.02, 0.48], [0.3, 0.44], [0.7, 0.49], [1.1, 0.43], [1.43, 0.48]]);
  for (let i = 0; i < 12; i++) scene.disc(lerpColor(leaf, i % 2 ? ink : pale, 0.2), 0.5 + i * 0.082, 0.5 + (i % 3) * 0.008, 0.045, 0.05);
  scene.rect(lerpColor(leaf, pale, 0.22), -0.02, 0.52, 1.45, 0.5);
  // Tulip rows run towards one point on the horizon.
  const flowers = [roof, look.sun, brights[0], pale, brights[brights.length - 1]];
  for (let i = -9; i < 13; i++) {
    const [a, b] = [0.62 + i * 0.03, 0.4 + i * 0.21];
    scene.poly(lerpColor(leaf, ink, 0.22), [[a, 0.55], [a + 0.03, 0.55], [b + 0.21, 1.03], [b, 1.03]]);
    scene.poly(flowers[(i + 20) % flowers.length], [[a + 0.004, 0.55], [a + 0.02, 0.55], [b + 0.15, 1.03], [b + 0.01, 1.03]]);
  }
  // Canal
  scene.poly(lerpColor(sky, ink, 0.08), [[1.02, 0.55], [1.1, 0.55], [1.44, 0.74], [1.44, 1.03], [1.36, 1.03]]);
  scene.poly(lerpColor(sky, pale, 0.4), [[1.1, 0.6], [1.13, 0.6], [1.36, 0.8], [1.3, 0.8]]);
  // Mill
  const x = 0.32 + shift;
  scene.poly(lerpColor(roof, ink, 0.15), [[x - 0.09, 0.32], [x + 0.09, 0.32], [x + 0.14, 0.7], [x - 0.14, 0.7]]);
  scene.poly(lerpColor(roof, ink, 0.4), [[x + 0.03, 0.32], [x + 0.09, 0.32], [x + 0.14, 0.7], [x + 0.05, 0.7]]);
  scene.rect(pale, x - 0.16, 0.5, 0.32, 0.022);
  scene.poly(ink, [[x - 0.1, 0.33], [x - 0.06, 0.24], [x + 0.05, 0.24], [x + 0.1, 0.33]]);
  scene.rect(pale, x - 0.03, 0.4, 0.05, 0.06);
  scene.rect(ink, x - 0.045, 0.6, 0.07, 0.1);
  const turn = 0.3 + random() * 0.9;
  for (let i = 0; i < 4; i++) {
    const [c, s] = [Math.cos(turn + (i * TAU) / 4), Math.sin(turn + (i * TAU) / 4)];
    const at = (u: number, v: number): Dot => [x - 0.01 + c * u - s * v, 0.3 + s * u + c * v];
    scene.poly(ink, [at(0, -0.008), at(0.27, -0.008), at(0.27, 0.008), at(0, 0.008)]);
    scene.poly(pale, [at(0.06, 0.008), at(0.26, 0.008), at(0.26, 0.062), at(0.06, 0.062)]);
    for (const u of [0.11, 0.16, 0.21]) scene.poly(ink, [at(u, 0.008), at(u + 0.007, 0.008), at(u + 0.007, 0.062), at(u, 0.062)]);
  }
  scene.disc(look.sun, x - 0.01, 0.3, 0.018);
  // Cottage
  scene.rect(pale, 0.86, 0.5, 0.13, 0.08);
  scene.poly(roof, [[0.84, 0.505], [0.89, 0.44], [0.97, 0.44], [1.01, 0.505]]);
  scene.rect(ink, 0.9, 0.53, 0.025, 0.05);
  return scene;
}

function castleValley(look: Look, random: Rand): Scene {
  const scene = new Scene();
  const { ink, pale, leaf, brights, roof, sky, sun } = look;
  skyAndSun(scene, look, 0.24 + random() * 0.2, 0.24);
  cloud(scene, pale, 1.18, 0.12, 1.1);
  cloud(scene, pale, 0.52, 0.12, 0.7);
  const far = lerpColor(sky, ink, 0.12);
  for (const [x, top, half] of [[0.12, 0.3, 0.3], [0.5, 0.22, 0.34], [1.32, 0.26, 0.34]]) {
    scene.poly(lerpColor(far, pale, 0.18), [[x - half, 0.62], [x, top], [x + half, 0.62]]);
    scene.poly(far, [[x, top], [x + half, 0.62], [x - half * 0.1, 0.62], [x + half * 0.12, top + 0.16]]);
    scene.poly(pale, [[x, top], [x + half * 0.26, top + 0.105], [x + half * 0.12, top + 0.09], [x + half * 0.02, top + 0.125], [x - half * 0.1, top + 0.085], [x - half * 0.24, top + 0.1]]);
  }
  scene.land(lerpColor(leaf, pale, 0.32), [[-0.02, 0.56], [0.3, 0.6], [0.7, 0.52], [0.98, 0.42], [1.2, 0.5], [1.43, 0.58]]);
  // Castle on its hill
  const wall = lerpColor(pale, sun, 0.22);
  const shade = lerpColor(wall, ink, 0.24);
  const tower = (x: number, top: number, w: number, foot: number, flag: string) => {
    scene.rect(wall, x, top, w, foot - top);
    scene.rect(shade, x + w * 0.62, top, w * 0.38, foot - top);
    scene.poly(roof, [[x - w * 0.18, top], [x + w / 2, top - w * 1.5], [x + w * 1.18, top]]);
    scene.poly(lerpColor(roof, ink, 0.3), [[x + w * 0.62, top], [x + w / 2, top - w * 1.5], [x + w * 1.18, top]]);
    scene.rect(ink, x + w * 0.3, top + w * 0.5, w * 0.22, w * 0.45);
    scene.poly(flag, [[x + w / 2, top - w * 1.5], [x + w / 2, top - w * 2.1], [x + w * 1.1, top - w * 1.8]]);
  };
  scene.rect(shade, 0.8, 0.31, 0.36, 0.16);
  tower(0.94, 0.2, 0.085, 0.46, brights[0]);
  tower(0.76, 0.27, 0.075, 0.48, brights[brights.length - 1]);
  tower(1.13, 0.28, 0.075, 0.5, brights[0]);
  scene.rect(wall, 0.84, 0.36, 0.29, 0.13);
  for (let i = 0; i < 5; i++) scene.rect(wall, 0.845 + i * 0.06, 0.335, 0.034, 0.03);
  scene.disc(ink, 0.985, 0.44, 0.03, 0.035);
  scene.rect(ink, 0.955, 0.44, 0.06, 0.05);
  scene.land(leaf, [[-0.02, 0.66], [0.25, 0.64], [0.6, 0.6], [0.98, 0.49], [1.25, 0.58], [1.43, 0.62]]);
  scene.poly(lerpColor(sun, pale, 0.55), [[0.965, 0.49], [1.005, 0.49], [1.08, 0.56], [0.98, 0.63], [0.86, 0.68], [0.96, 0.76], [0.84, 0.76], [0.74, 0.68], [0.88, 0.6], [1.0, 0.56]]);
  // Lake with a swan
  scene.disc(lerpColor(leaf, ink, 0.3), 0.72, 0.88, 0.66, 0.135);
  scene.disc(sky, 0.72, 0.88, 0.63, 0.115);
  scene.disc(lerpColor(sky, pale, 0.35), 0.86, 0.84, 0.3, 0.028);
  scene.disc(lerpColor(sky, pale, 0.35), 0.46, 0.93, 0.22, 0.018);
  scene.disc(pale, 0.62, 0.885, 0.065, 0.032);
  scene.poly(pale, [[0.57, 0.88], [0.555, 0.8], [0.575, 0.785], [0.59, 0.8], [0.58, 0.815], [0.6, 0.87]]);
  scene.poly(roof, [[0.56, 0.795], [0.53, 0.81], [0.558, 0.812]]);
  // Trees
  for (const [x, y, s] of [[0.06, 0.66, 1.2], [0.2, 0.68, 0.9], [0.36, 0.67, 1.05], [1.34, 0.68, 1.25], [1.2, 0.7, 0.8], [0.5, 0.66, 0.7]]) {
    scene.rect(ink, x - 0.008 * s, y, 0.016 * s, 0.07 * s);
    scene.disc(lerpColor(leaf, ink, 0.32), x, y - 0.03 * s, 0.062 * s, 0.075 * s);
    scene.disc(lerpColor(leaf, pale, 0.14), x - 0.014 * s, y - 0.045 * s, 0.04 * s, 0.05 * s);
  }
  balloon(scene, look, 0.7, 0.14, 0.75, pick(brights, random()), pale);
  for (let i = 0; i < 16; i++) scene.disc(i % 3 === 0 ? roof : i % 3 === 1 ? sun : pale, ((i * 0.37) % 1) * 1.38, 0.975 + (i % 3) * 0.012, 0.014);
  return scene;
}

function lighthouseCoast(look: Look, random: Rand): Scene {
  const scene = new Scene();
  const { ink, pale, leaf, brights, roof, sky, sun } = look;
  skyAndSun(scene, look, 0.6 + random() * 0.15, 0.36);
  cloud(scene, pale, 0.3, 0.14, 1.2);
  cloud(scene, pale, 0.86, 0.12, 0.8);
  const sea = lerpColor(sky, ink, 0.14);
  scene.rect(sea, -0.02, 0.48, 1.45, 0.6);
  for (let i = 0; i < 6; i++) scene.poly(sun, [[0.6 - i * 0.014, 0.5 + i * 0.042], [0.72 + i * 0.014, 0.5 + i * 0.042], [0.7 + i * 0.014, 0.515 + i * 0.042], [0.62 - i * 0.014, 0.515 + i * 0.042]]);
  for (const [x, y, s, tint] of [[0.4, 0.56, 1, 0], [0.88, 0.53, 0.6, 1], [0.24, 0.7, 1.35, 2]]) {
    scene.poly(tint === 0 ? pale : pick(brights, tint / 3), [[x, y - 0.17 * s], [x, y - 0.012 * s], [x + 0.1 * s, y - 0.012 * s]]);
    scene.poly(pale, [[x - 0.012 * s, y - 0.14 * s], [x - 0.012 * s, y - 0.012 * s], [x - 0.07 * s, y - 0.012 * s]]);
    scene.poly(roof, [[x - 0.085 * s, y], [x + 0.11 * s, y], [x + 0.08 * s, y + 0.035 * s], [x - 0.06 * s, y + 0.035 * s]]);
  }
  for (let row = 0; row < 5; row++) {
    const color = lerpColor(sea, row % 2 === 0 ? pale : ink, 0.16 + row * 0.03);
    const y = 0.74 + row * 0.06;
    const wave: Dot[] = Array.from({ length: 15 }, (_, i) => [-0.03 + i * 0.106, y + (i % 2 === 0 ? 0.014 : -0.014)]);
    scene.land(color, wave);
  }
  // Cliff, village and lighthouse
  scene.land(lerpColor(ink, sky, 0.25), [[0.96, 0.8], [1.0, 0.62], [1.06, 0.52], [1.43, 0.47]], 0.86);
  scene.land(leaf, [[1.0, 0.56], [1.08, 0.49], [1.25, 0.46], [1.43, 0.44]], 0.56);
  scene.poly(lerpColor(ink, sky, 0.42), [[1.02, 0.6], [1.1, 0.57], [1.08, 0.72], [1.0, 0.8]]);
  scene.disc(pale, 1.0, 0.83, 0.12, 0.02);
  scene.disc(pale, 1.26, 0.86, 0.2, 0.022);
  const x = 1.2;
  for (let i = 0; i < 5; i++) scene.poly(i % 2 === 0 ? pale : roof, [[x - 0.04 - i * 0.005, 0.18 + i * 0.056], [x + 0.04 + i * 0.005, 0.18 + i * 0.056], [x + 0.045 + i * 0.005, 0.237 + i * 0.056], [x - 0.045 - i * 0.005, 0.237 + i * 0.056]]);
  scene.poly(withAlpha(ink, 0.22), [[x + 0.015, 0.18], [x + 0.04, 0.18], [x + 0.065, 0.46], [x + 0.022, 0.46]]);
  scene.rect(ink, x - 0.055, 0.165, 0.11, 0.018);
  scene.rect(sun, x - 0.03, 0.115, 0.06, 0.052);
  scene.poly(roof, [[x - 0.045, 0.118], [x, 0.065], [x + 0.045, 0.118]]);
  for (const [hx, tint] of [[1.3, 0], [1.38, 1]] as const) {
    scene.rect(pale, hx - 0.03, 0.4, 0.065, 0.06);
    scene.poly(brights[tint % brights.length], [[hx - 0.04, 0.402], [hx + 0.002, 0.35], [hx + 0.045, 0.402]]);
    scene.rect(ink, hx - 0.008, 0.425, 0.018, 0.035);
  }
  for (const [gx, gy] of [[0.48, 0.25], [0.56, 0.21], [1.02, 0.3]]) {
    scene.poly(ink, [[gx - 0.04, gy - 0.02], [gx - 0.015, gy - 0.024], [gx, gy], [gx + 0.015, gy - 0.024], [gx + 0.04, gy - 0.02], [gx + 0.016, gy - 0.014], [gx, gy + 0.012], [gx - 0.016, gy - 0.014]]);
  }
  return scene;
}

const SCENES = [windmillFields, castleValley, lighthouseCoast];

// ── Pieces ──────────────────────────────────────────────────────────────────

/** Start point and cubic curves, so the piece on the other side can go back along the same cut. */
type Cut = readonly Dot[];

function cutBetween(a: Dot, b: Dot, out: number, slide: number, size: number): Cut {
  const [dx, dy] = [b[0] - a[0], b[1] - a[1]];
  const at = (t: number, n: number): Dot => [a[0] + dx * t - dy * n * out, a[1] + dy * t + dx * n * out];
  const m = 0.5 + slide;
  const s = size;
  return [
    a, at(m * 0.5, -0.05), at(m + 0.02 * s, -0.07), at(m - 0.1 * s, 0.06 * s), at(m - 0.15 * s, 0.14 * s), at(m - 0.21 * s, 0.26 * s), at(m, 0.27 * s), at(m + 0.21 * s, 0.26 * s), at(m + 0.15 * s, 0.14 * s), at(m + 0.1 * s, 0.06 * s), at(m - 0.02 * s, -0.07), at(m + (1 - m) * 0.5, -0.05), b,
  ];
}

function follow(ctx: Ctx, cut: Cut, back = false) {
  const dots = back ? [...cut].reverse() : cut;
  for (let i = 1; i < dots.length; i += 3) {
    if (dots.length === 2) ctx.lineTo(...dots[1]);
    else ctx.bezierCurveTo(...dots[i], ...dots[i + 1], ...dots[i + 2]);
  }
}

class Puzzle {
  readonly cols: number;
  readonly rows: number;
  private across: Cut[] = [];
  private down: Cut[] = [];
  /** Side of a piece, in the units of the picture (1 is its height). */
  readonly w: number;
  readonly h: number;

  constructor(pieceSize: number, random: Rand) {
    this.cols = Math.max(4, Math.round(PUZZLE_W / PIECE / pieceSize));
    this.rows = Math.max(3, Math.round(PUZZLE_H / PIECE / pieceSize));
    this.w = PUZZLE_W / PUZZLE_H / this.cols;
    this.h = 1 / this.rows;
    // As many numbers as the smallest pieces need, whatever the size
    const sides = Array.from({ length: 480 }, random);
    let next = 0;
    for (let r = 0; r <= this.rows; r++) {
      for (let c = 0; c < this.cols; c++) {
        const [a, b]: Dot[] = [[c * this.w, r * this.h], [(c + 1) * this.w, r * this.h]];
        const roll = sides[next++];
        this.across.push(r === 0 || r === this.rows ? [a, b] : cutBetween(a, b, roll < 0.5 ? 1 : -1, ((roll * 16) % 1) * 0.12 - 0.06, 0.92 + ((roll * 64) % 1) * 0.16));
      }
    }
    for (let r = 0; r < this.rows; r++) {
      for (let c = 0; c <= this.cols; c++) {
        const [a, b]: Dot[] = [[c * this.w, r * this.h], [c * this.w, (r + 1) * this.h]];
        const roll = sides[next++];
        this.down.push(c === 0 || c === this.cols ? [a, b] : cutBetween(a, b, roll < 0.5 ? 1 : -1, ((roll * 16) % 1) * 0.12 - 0.06, 0.92 + ((roll * 64) % 1) * 0.16));
      }
    }
  }

  trace(ctx: Ctx, col: number, row: number) {
    const { cols } = this;
    ctx.moveTo(col * this.w, row * this.h);
    follow(ctx, this.across[row * cols + col]);
    follow(ctx, this.down[row * (cols + 1) + col + 1]);
    follow(ctx, this.across[(row + 1) * cols + col], true);
    follow(ctx, this.down[row * (cols + 1) + col], true);
    ctx.closePath();
  }

  isBorder(col: number, row: number) {
    return col === 0 || row === 0 || col === this.cols - 1 || row === this.rows - 1;
  }
}

interface Loose {
  col: number;
  row: number;
  x: number;
  y: number;
  turn: number;
  flipped: boolean;
}

/** One loose piece on the table. `size` is the height of the whole picture on the table. */
function drawLoose(ctx: Ctx, look: Look, puzzle: Puzzle, scene: Scene, piece: Loose, size: number, pixel: number) {
  const { col, row, x, y, turn, flipped } = piece;
  const [cx, cy] = [(col + 0.5) * puzzle.w, (row + 0.5) * puzzle.h];
  const [cos, sin] = [Math.cos(turn), Math.sin(turn)];
  /** Move by a distance on the table, whatever way the piece lies. */
  const shift = (dx: number, dy: number) => ctx.translate(((dx * cos + dy * sin) / size) * (flipped ? -1 : 1), (-dx * sin + dy * cos) / size);
  const outline = () => {
    ctx.beginPath();
    puzzle.trace(ctx, col, row);
  };
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(turn);
  ctx.scale(flipped ? -size : size, size);
  ctx.translate(-cx, -cy);
  ctx.save();
  shift(0.009, 0.012);
  ctx.fillStyle = withAlpha(look.ink, 0.28);
  outline();
  ctx.fill();
  ctx.restore();
  ctx.save();
  shift(0.0028, 0.0042);
  ctx.fillStyle = lerpColor(look.card, look.ink, 0.36);
  outline();
  ctx.fill();
  ctx.restore();
  ctx.save();
  outline();
  ctx.clip();
  const [rx, ry] = [puzzle.w * 0.85, puzzle.h * 0.85];
  if (flipped) {
    ctx.fillStyle = look.card;
    ctx.fillRect(cx - rx, cy - ry, rx * 2, ry * 2);
    ctx.fillStyle = lerpColor(look.card, look.ink, 0.13);
    if (pixel > 40) for (let i = 0; i < 9; i++) ctx.fillRect(cx - rx + ((i * 0.37) % 1) * rx * 2, cy - ry + ((i * 0.61) % 1) * ry * 2, rx * 0.2, ry * 0.035);
  } else {
    scene.draw(ctx, [cx - rx, cy - ry, cx + rx, cy + ry]);
  }
  ctx.lineWidth = 0.0055 / size;
  for (const [color, by] of pixel < 44 ? [] : [[withAlpha(look.pale, 0.7), 0.0022], [withAlpha(look.ink, 0.3), -0.0022]] as const) {
    ctx.save();
    shift(by, by);
    ctx.strokeStyle = color;
    outline();
    ctx.stroke();
    ctx.restore();
  }
  ctx.restore();
  ctx.restore();
}

// ── On the table ────────────────────────────────────────────────────────────

function boxLid(ctx: Ctx, look: Look, scene: Scene, w: number, tint: string) {
  const h = w * 0.76;
  const side = lerpColor(tint, look.ink, 0.3);
  ctx.fillStyle = withAlpha(look.ink, 0.26);
  ctx.fillRect(-w / 2 + 0.016, -h / 2 + 0.02, w, h);
  ctx.fillStyle = side;
  ctx.fillRect(-w / 2 + 0.005, -h / 2 + 0.007, w, h);
  ctx.fillStyle = tint;
  ctx.fillRect(-w / 2, -h / 2, w, h);
  const s = (w * 0.9) / (PUZZLE_W / PUZZLE_H);
  ctx.save();
  ctx.translate(-w * 0.45, -h / 2 + w * 0.05);
  ctx.scale(s, s);
  ctx.beginPath();
  ctx.rect(0, 0, PUZZLE_W / PUZZLE_H, 1);
  ctx.clip();
  scene.draw(ctx);
  ctx.restore();
  // A strip of the picture's own knobs instead of a title
  ctx.fillStyle = contrastingColor(tint, [look.pale, look.ink], 1.6);
  for (let i = 0; i < 3; i++) {
    const x = -w * 0.41 + i * w * 0.075;
    ctx.beginPath();
    ctx.rect(x, h / 2 - w * 0.075, w * 0.045, w * 0.042);
    ctx.arc(x + w * 0.0225, h / 2 - w * 0.08, w * 0.012, 0, TAU);
    ctx.fill();
  }
  ctx.fillRect(w * 0.12, h / 2 - w * 0.062, w * 0.31, w * 0.016);
}

function teaCup(ctx: Ctx, look: Look, r: number, tint: string) {
  const disc = (color: string, radius: number, x = 0, y = 0) => {
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(x, y, radius, 0, TAU);
    ctx.fill();
  };
  disc(withAlpha(look.ink, 0.26), r, 0.012, 0.016);
  disc(lerpColor(look.pale, tint, 0.25), r);
  disc(tint, r * 0.9);
  disc(look.pale, r * 0.8);
  disc(withAlpha(look.ink, 0.2), r * 0.6, r * 0.05, r * 0.07);
  ctx.strokeStyle = tint;
  ctx.lineWidth = r * 0.13;
  ctx.beginPath();
  ctx.arc(r * 0.68, 0, r * 0.2, -2.2, 2.2);
  ctx.stroke();
  disc(tint, r * 0.58);
  disc(look.pale, r * 0.5);
  disc(lerpColor(look.sun, look.ink, 0.45), r * 0.45);
  ctx.strokeStyle = withAlpha(look.pale, 0.55);
  ctx.lineWidth = r * 0.05;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.arc(0, 0, r * 0.33, Math.PI * 1.05, Math.PI * 1.45);
  ctx.stroke();
}

// scheme-mode: semantic — bg is the table, a landscape in the other colours lies on the pieces
export const jigsawPicturePartial: PatternGenerator = {
  name: 'jigsaw-picture-partial',
  displayName: 'Half-Done Jigsaw Picture',
  description:
    'A jigsaw puzzle that is half done: the border and part of a landscape are finished, and loose pieces with their own bit of the picture lie around it, some turned over, some in small sorted heaps, beside the box and a cup of tea. Puzzle, game night, windmill, castle, lighthouse.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const solved = getParam(options, paramDefs, 'solved');
    const scatter = getParam(options, paramDefs, 'scatter');
    const granularity = getParam(options, paramDefs, 'granularity');

    const byLight = [bg, ...fgColors].sort((a, b) => contrastRatio(b, '#000000') - contrastRatio(a, '#000000'));
    const pale = byLight[0];
    const ink = byLight[byLight.length - 1];
    const colours = withoutColor(withoutColor(fgColors, ink), pale);
    const sun = nearestHue(colours, 45);
    const rest = withoutColor(colours, sun);
    const sky = nearestHue(rest, 210);
    const leaf = nearestHue(withoutColor(rest, sky), 135);
    const roof = nearestHue(withoutColor(rest, sky), 8);
    const one = colours.length < 3;
    const look: Look = {
      ink,
      pale,
      air: airOf(sky, pale),
      sky: one ? lerpColor(sky, pale, 0.3) : sky,
      leaf: one ? lerpColor(leaf, ink, 0.25) : leaf,
      sun: one ? lerpColor(sun, pale, 0.45) : sun,
      roof,
      brights: withoutColor(withoutColor(rest, sky), leaf),
      card: lerpColor(lerpColor(pale, sun, 0.45), ink, 0.16),
    };

    const unit = Math.min(width, height) / granularity;
    // A piece needs some pixels to show its knobs and its bit of the picture.
    const pieceSize = getParam(options, paramDefs, 'pieceSize') * Math.max(1, 20 / (PIECE * unit));
    const place = forkPlaces(rand);
    const visible = pictureTest({ width, height }, { unit });
    const halfX = width / 2 / unit;
    const halfY = height / 2 / unit;
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);

    // Planks
    const [shiftX, shiftY] = rolls(place(0), 2);
    const plank = 0.21;
    for (let i = -Math.ceil(halfY / plank) - 1; i <= Math.ceil(halfY / plank) + 1; i++) {
      const random = place(1, i);
      const [joint, knot] = rolls(random, 2);
      const y = (i + shiftY) * plank;
      const line = contrastRatio(bg, ink) > 1.3 ? ink : pale;
      const long = 1.9;
      for (let k = Math.floor((-halfX - joint) / long) - 1; (k + joint) * long < halfX + 0.1; k++) {
        const color = lerpColor(bg, line === ink ? sun : pale, place(9, i, k)() < 0.5 ? 0 : 0.06);
        ctx.fillStyle = color;
        ctx.fillRect((k + joint) * long, y, long + 0.004, plank + 0.004);
        ctx.fillStyle = lerpColor(color, line, 0.16);
        ctx.fillRect((k + joint) * long, y, long, 0.004);
        ctx.fillRect((k + joint) * long, y, 0.004, plank);
        ctx.strokeStyle = lerpColor(color, line, 0.08);
        ctx.lineWidth = 0.004;
        for (const [dy, dx] of [[0.28, 0.1], [0.5, 0.9], [0.74, 0.35]]) {
          const x0 = (k + joint + dx * 0.6) * long;
          ctx.beginPath();
          ctx.moveTo(x0, y + plank * dy);
          ctx.quadraticCurveTo(x0 + 0.24, y + plank * (dy + (knot - 0.5) * 0.24), x0 + 0.5 + knot * 0.2, y + plank * dy);
          ctx.stroke();
        }
      }
    }

    const cols = Math.ceil(halfX / CELL_X) + 1;
    const rowsOut = Math.ceil(halfY / CELL_Y) + 1;
    for (let gy = -rowsOut; gy <= rowsOut; gy++) {
      for (let gx = -cols; gx <= cols; gx++) {
        const random = place(2, gx, gy);
        const [jx, jy, lean, sceneRoll, startRoll, lidSide, lidTint, cupRoll, cupTint, lidLean] = rolls(random, 10);
        const X = (gx + (shiftX - 0.5) * 0.4 + (gy & 1) * 0.5) * CELL_X;
        const Y = (gy + (shiftY - 0.5) * 0.3) * CELL_Y;
        if (!visible(X, Y, CELL_X * 0.62)) continue;
        const scene = SCENES[Math.floor(((sceneRoll + (gx * 2 + gy) / 3) % 1 + 1) % 1 * SCENES.length)](look, place(3, gx, gy));
        const puzzle = new Puzzle(pieceSize, place(4, gx, gy));
        const [px, py] = [X - 0.06 + (jx - 0.5) * 0.12, Y + (jy - 0.5) * 0.1];
        const angle = (lean - 0.5) * 0.16;
        const size = PUZZLE_H;
        const [cos, sin] = [Math.cos(angle), Math.sin(angle)];

        // The border first, then outwards from one spot; the sky is always hard.
        const start: Dot = [startRoll * PUZZLE_W / PUZZLE_H, 0.75];
        const inner: { col: number; row: number; hard: number }[] = [];
        const order = place(5, gx, gy);
        const extraWork = Array.from({ length: 200 }, order);
        for (let row = 1; row < puzzle.rows - 1; row++) {
          for (let col = 1; col < puzzle.cols - 1; col++) {
            const [cx, cy] = [(col + 0.5) * puzzle.w, (row + 0.5) * puzzle.h];
            inner.push({ col, row, hard: Math.hypot(cx - start[0], (cy - start[1]) * 1.1) + extraWork[(row * puzzle.cols + col) % 200] * 0.24 });
          }
        }
        inner.sort((a, b) => a.hard - b.hard);
        const done = Math.round(inner.length * solved);
        const open = inner.slice(done);
        const isOpen = new Set(open.map(({ col, row }) => row * puzzle.cols + col));

        // Finished part
        const traceDone = () => {
          ctx.beginPath();
          for (let row = 0; row < puzzle.rows; row++) for (let col = 0; col < puzzle.cols; col++) if (!isOpen.has(row * puzzle.cols + col)) puzzle.trace(ctx, col, row);
        };
        const enter = (dx = 0, dy = 0) => {
          ctx.translate(px + dx, py + dy);
          ctx.rotate(angle);
          ctx.scale(size, size);
          ctx.translate(-PUZZLE_W / PUZZLE_H / 2, -0.5);
        };
        for (const [dx, dy, color] of [[0.008, 0.011, withAlpha(ink, 0.26)], [0.003, 0.0045, lerpColor(look.card, ink, 0.36)]] as const) {
          ctx.save();
          enter(dx, dy);
          ctx.fillStyle = color;
          traceDone();
          ctx.fill();
          ctx.restore();
        }
        ctx.save();
        enter();
        ctx.save();
        traceDone();
        ctx.clip();
        scene.draw(ctx);
        ctx.restore();
        ctx.lineWidth = Math.max(0.0036, 0.8 / unit) / size;
        for (const [color, by] of [[withAlpha(pale, 0.5), 0.0022], [withAlpha(ink, 0.42), 0]] as const) {
          if (by > 0 && unit * PIECE * pieceSize < 40) continue;
          ctx.save();
          ctx.translate(by / size, by / size);
          ctx.strokeStyle = color;
          traceDone();
          if (by > 0) ctx.clip();
          traceDone();
          ctx.stroke();
          ctx.restore();
        }
        ctx.restore();

        // Box and cup keep to the sides of the puzzle.
        const taken: { x: number; y: number; r: number }[] = [];
        const side = 1;
        const lidW = 0.34;
        const lid = { x: X + side * (CELL_X / 2 - 0.08), y: Y + (lidSide < 0.5 ? -1 : 1) * (0.24 + cupRoll * 0.1), r: 0.2 };
        ctx.save();
        ctx.translate(lid.x, lid.y);
        ctx.rotate((lidLean - 0.5) * 0.9);
        boxLid(ctx, look, scene, lidW, pick(look.brights, lidTint));
        ctx.restore();
        taken.push(lid);
        const cup = { x: X + side * (CELL_X / 2 - 0.05), y: Y + (lidSide < 0.5 ? 1 : -1) * (0.18 + cupTint * 0.16), r: 0.1 };
        ctx.save();
        ctx.translate(cup.x, cup.y);
        ctx.rotate(cupTint * TAU);
        teaCup(ctx, look, 0.078, pick(look.brights, cupTint));
        ctx.restore();
        taken.push(cup);

        // Loose pieces: heaps sorted by colour, the rest anywhere there is room.
        const pr = (Math.max(puzzle.w, puzzle.h) * size) / 2;
        const onDone = (x: number, y: number, r: number): boolean => {
          const [dx, dy] = [x - px, y - py];
          const u = (dx * cos + dy * sin) / size + PUZZLE_W / PUZZLE_H / 2;
          const v = (-dx * sin + dy * cos) / size + 0.5;
          const reach = r / size;
          if (u < -reach || v < -reach || u > PUZZLE_W / PUZZLE_H + reach || v > 1 + reach) return false;
          for (const [a, b] of [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1], [0.7, 0.7], [-0.7, 0.7], [0.7, -0.7], [-0.7, -0.7]]) {
            const [c, w] = [Math.floor((u + a * reach) / puzzle.w), Math.floor((v + b * reach) / puzzle.h)];
            if (c >= 0 && w >= 0 && c < puzzle.cols && w < puzzle.rows && !isOpen.has(w * puzzle.cols + c)) return true;
          }
          return false;
        };
        const bySky = [...open].sort((a, b) => a.row - b.row);
        const heapSize = Math.min(7, Math.floor(open.length * (1.05 - scatter) * 0.55));
        const loose: Loose[] = [];
        const lots = place(6, gx, gy);
        const heaps = [bySky.slice(0, heapSize), bySky.slice(bySky.length - heapSize)].filter((heap) => heap.length > 1);
        const inHeap = new Set(heaps.flat().map(({ col, row }) => row * puzzle.cols + col));
        const spot = (stream: Rand, r: number, gap: number) => {
          for (let i = 0; i < 60; i++) {
            const x = X + (stream() - 0.5) * (CELL_X - r * 2);
            const y = Y + (stream() - 0.5) * (CELL_Y + 0.08);
            if (onDone(x, y, r * 1.15) || taken.some((other) => Math.hypot(other.x - x, other.y - y) < other.r + r + gap)) continue;
            return { x, y };
          }
          return null;
        };
        for (const heap of [0, 1]) {
          const stream = place(7, gx, gy, heap);
          const pieces = heaps[heap] ?? [];
          const at = pieces.length > 0 ? spot(stream, pr * 1.9, 0.006) : null;
          if (!at) {
            for (const { col, row } of pieces) inHeap.delete(row * puzzle.cols + col);
            continue;
          }
          taken.push({ ...at, r: pr * 1.9 });
          for (const [i, { col, row }] of pieces.entries()) {
            const [a, b, turn] = rolls(stream, 3);
            const out = pr * 1.15 * Math.sqrt((i + 0.3) / pieces.length);
            loose.push({ col, row, x: at.x + Math.cos(i * 2.4 + a) * out, y: at.y + Math.sin(i * 2.4 + a) * out, turn: turn * TAU, flipped: b < 0.12 });
          }
        }
        for (const { col, row } of open) {
          if (inHeap.has(row * puzzle.cols + col)) continue;
          const stream = place(8, gx * 64 + col, gy * 64 + row);
          const [turn, flip] = rolls(stream, 2);
          const at = spot(stream, pr * 1.12, 0.003);
          if (!at) continue;
          taken.push({ ...at, r: pr * 1.12 });
          const straight = Math.round(turn * 4) * (TAU / 4) + (turn * 7 - Math.floor(turn * 7) - 0.5) * scatter * 1.5;
          loose.push({ col, row, ...at, turn: straight, flipped: flip < 0.1 + scatter * 0.14 });
        }
        lots();
        for (const piece of loose) if (visible(piece.x, piece.y, pr * 2)) drawLoose(ctx, look, puzzle, scene, piece, size, unit * pr * 2);
      }
    }
    ctx.restore();
  },
};
