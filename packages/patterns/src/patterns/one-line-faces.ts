import type { ParamDef, PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, createRandom, getParam, getStaticParamKeys, hashString, hexToRgb, lerpColor, randomizeDefaults, rgbToHsl } from '@takazudo/zudo-patterns-sdk';
import { blobPoints, contrastingColor, forkRand, traceClosedPath } from '@takazudo/zudo-patterns-sdk/illustration';
import type { Point, Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const TAU = Math.PI * 2;

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'faceSize', label: 'Face Size', min: 0.85, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'lineWeight', label: 'Line Weight', min: 0.7, max: 2.5, step: 0.1, defaultValue: 1 },
  { type: 'slider', key: 'looseness', label: 'Looseness', min: 0, max: 1, step: 0.05, defaultValue: 0.25 },
  granularityParam({ min: 0.9 }),
];

/** Room for one face along the line, and between two lines, as shares of the canvas's short side. */
const SLOT = 0.56;
const LANE = 0.6;

type Pair = readonly [x: number, y: number];

/**
 * Faces in a box from -1 to 1, each one unbroken line that comes in at the lower
 * left and leaves at the lower right.
 */
const PROFILE_HAIR: readonly (readonly Pair[])[] = [
  // A bun on the back of the head, with the hairline drawn on the way out of it.
  [[-0.7, -0.34], [-0.8, -0.6], [-1.04, -0.72], [-1.02, -1.04], [-0.7, -1.12], [-0.52, -0.88], [-0.68, -0.64], [-0.4, -0.88], [0.0, -1.0], [0.3, -0.9], [0.1, -0.56], [-0.2, -0.4], [0.12, -0.52], [0.34, -0.8]],
  // Loose curls from the neck to the forehead.
  [[-0.92, -0.06], [-0.98, -0.3], [-0.7, -0.26], [-0.84, -0.46], [-1.0, -0.64], [-0.7, -0.78], [-0.58, -0.54], [-0.7, -0.92], [-0.4, -1.12], [-0.22, -0.8], [-0.26, -1.08], [0.06, -1.18], [0.2, -0.86], [0.16, -1.06], [0.48, -1.02], [0.44, -0.74]],
  // A swept fringe.
  [[-0.76, -0.42], [-0.54, -0.86], [-0.1, -1.04], [0.34, -0.96], [0.56, -0.74], [0.3, -0.52], [-0.06, -0.52], [-0.3, -0.34], [-0.02, -0.6], [0.3, -0.72]],
];

function profileFace(rand: Rand): Pair[] {
  const nose = 0.72 + rand() * 0.2;
  const lips = 0.56 + rand() * 0.07;
  const brow = -0.34 + rand() * 0.08;
  const crown = PROFILE_HAIR[Math.floor(rand() * PROFILE_HAIR.length)];
  return [
    [-0.62, 0.98], [-0.5, 0.72], [-0.6, 0.34], [-0.76, 0],
    ...crown,
    [0.48, -0.56], [0.47, brow], [0.45, -0.17], [0.58, 0.0], [nose, 0.17], [0.66, 0.25], [0.52, 0.27],
    [lips, 0.35], [lips + 0.03, 0.42], [0.44, 0.455], [lips + 0.01, 0.49], [lips - 0.01, 0.57], [0.49, 0.63],
    [0.54, 0.74], [0.42, 0.88], [0.18, 0.84], [-0.08, 0.64], [-0.2, 0.36],
    [-0.36, 0.2], [-0.36, -0.02], [-0.22, -0.06], [-0.16, 0.08], [-0.24, 0.17], [-0.22, 0.02], [-0.06, -0.2],
    [0.14, brow - 0.03], [0.34, brow], [0.3, -0.2], [0.14, -0.14], [0.22, -0.06], [0.36, -0.12], [0.24, -0.19], [0.1, -0.1],
    [0.02, 0.2], [0.02, 0.6], [0.06, 0.92], [0.3, 1.04],
  ];
}

function frontFace(rand: Rand): Pair[] {
  const wide = 0.94 + rand() * 0.14;
  const smile = 0.03 + rand() * 0.07;
  const curls = rand() < 0.55;
  const hair: Pair[] = curls
    ? [[-0.7, -0.2], [-0.92, -0.42], [-0.72, -0.62], [-0.56, -0.46], [-0.72, -0.84], [-0.42, -1.04], [-0.26, -0.78], [-0.24, -1.1], [0.06, -1.16], [0.14, -0.86], [0.24, -1.1], [0.56, -1.0], [0.48, -0.7], [0.76, -0.74], [0.86, -0.44], [0.62, -0.32]]
    : [[-0.74, -0.3], [-0.64, -0.82], [-0.14, -1.08], [0.02, -0.86], [-0.3, -0.56], [-0.56, -0.4], [-0.2, -0.6], [0.06, -0.92], [0.3, -0.6], [0.58, -0.42], [0.28, -0.72], [0.08, -1.0], [0.44, -1.0], [0.72, -0.6]];
  return ([
    [-0.86, 1.02], [-0.42, 0.98], [-0.3, 0.8], [-0.46, 0.5], [-0.64, 0.16],
    ...hair,
    [0.64, -0.04], [0.58, 0.32], [0.34, 0.68], [0.02, 0.86], [-0.24, 0.72],
    [-0.28, 0.5], [-0.12, 0.42], [0, 0.46], [0.12, 0.42], [0.3, 0.46 - smile], [0.14, 0.56], [0, 0.6], [-0.16, 0.54], [-0.26, 0.45 - smile],
    [-0.16, 0.3], [-0.1, 0.18], [0.02, 0.24], [0.12, 0.18], [0.02, 0.06], [-0.04, -0.14],
    [-0.16, -0.32], [-0.36, -0.36], [-0.52, -0.24], [-0.44, -0.1], [-0.3, -0.18], [-0.16, -0.1], [-0.3, -0.03], [-0.44, -0.1],
    [-0.28, -0.13], [-0.02, -0.08], [0.14, -0.08], [0.28, -0.18], [0.44, -0.09], [0.29, -0.02], [0.16, -0.08],
    [0.12, -0.24], [0.28, -0.36], [0.5, -0.3], [0.66, -0.14], [0.8, -0.1], [0.78, 0.12], [0.6, 0.2],
    [0.44, 0.5], [0.3, 0.8], [0.42, 0.98], [0.86, 1.02],
  ] as Pair[]).map(([x, y]) => [x * wide, y] as const);
}

function traceOpenPath(ctx: CanvasRenderingContext2D, points: readonly Point[]): void {
  ctx.moveTo(points[0].x, points[0].y);
  for (let i = 0; i < points.length - 1; i++) {
    const p0 = points[Math.max(0, i - 1)];
    const p1 = points[i];
    const p2 = points[i + 1];
    const p3 = points[Math.min(points.length - 1, i + 2)];
    // Handles never grow past the piece they belong to, so short details next to long sweeps stay clean.
    const reach = Math.hypot(p2.x - p1.x, p2.y - p1.y) * 0.36;
    const handle = (from: Point, to: Point) => {
      const span = Math.hypot(to.x - from.x, to.y - from.y) || 1;
      return { x: ((to.x - from.x) / span) * reach, y: ((to.y - from.y) / span) * reach };
    };
    const a = handle(p0, p2);
    const b = handle(p1, p3);
    ctx.bezierCurveTo(p1.x + a.x, p1.y + a.y, p2.x - b.x, p2.y - b.y, p2.x, p2.y);
  }
}

// scheme-mode: semantic — bg, the strongest fg as the line, the others as flat shapes behind it
export const oneLineFaces: PatternGenerator = {
  name: 'one-line-faces',
  displayName: 'One Line Faces',
  description:
    'Continuous single-line drawings of faces, in profile and from the front, strung along one wandering pen line with loops between them, over loose flat colour shapes.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const faceSize = getParam(options, paramDefs, 'faceSize');
    const lineWeight = getParam(options, paramDefs, 'lineWeight');
    const looseness = getParam(options, paramDefs, 'looseness');
    const granularity = getParam(options, paramDefs, 'granularity');
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const line = contrastingColor(bg, fgColors, 6);
    // Shapes sit under the line, so they must not swallow it: tint them, or leave out greys that a tint makes dull.
    const isClear = (color: string) => contrastRatio(line, color) >= 2.6;
    const under = fgColors
      .filter((color) => color !== line && (isClear(color) || rgbToHsl(...hexToRgb(color)).s > 20))
      .map((color) => (isClear(color) ? color : lerpColor(color, bg, 0.6)));
    if (under.length === 0) under.push(lerpColor(line, bg, 0.78));

    const mood = forkRand(rand);
    const seed = Math.floor(mood() * 4294967296);
    const phase = mood() * TAU;
    const unit = Math.min(width, height) / granularity;
    const slot = SLOT * unit;
    const lane = LANE * unit;
    const rows = Math.ceil(height / 2 / lane) + 2;
    const cols = Math.ceil(width / 2 / slot) + 2;

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    const lines: Point[][] = [];
    for (let row = -rows; row <= rows; row++) {
      const path: Point[] = [];
      for (let col = -cols; col <= cols; col++) {
        const own = createRandom(hashString(`${seed}:${row}:${col}`));
        const small = own() < 0.36;
        const size = unit * (small ? 0.15 : 0.25) * (0.92 + own() * 0.16) * faceSize;
        const cx = (col + (row & 1) * 0.5) * slot + (own() - 0.5) * slot * 0.12;
        // Neighbouring lines drift up and down together, so they wander without running into each other.
        const drift = Math.sin(col * 0.9 + row * 0.35 + phase) * lane * 0.2 + Math.sin(col * 0.37 - row * 0.2 + phase * 2) * lane * 0.22;
        const cy = row * lane + drift + (own() - 0.5) * lane * (small ? 0.4 : 0.14);
        const tilt = (own() - 0.5) * 0.5;
        const mirrored = own() < 0.5;
        const isProfile = own() < 0.6;
        const shape = isProfile ? profileFace(own) : frontFace(own);
        const color = under[Math.floor(own() * under.length)];
        const other = under[Math.floor(own() * under.length)];

        // The flat shape is about as big as the head but never lines up with it.
        const slide = (own() - 0.5) * size * 0.5;
        ctx.fillStyle = color;
        ctx.beginPath();
        traceClosedPath(ctx, blobPoints(own, { x: cx + slide, y: cy + size * 0.05, rx: size * 0.82, ry: size * 0.95, points: 7, irregularity: 0.22 }));
        ctx.fill();
        // Small pebbles between the faces.
        const px = cx + slot * 0.5 + (own() - 0.5) * slot * 0.16;
        const py = cy + (own() < 0.5 ? -1 : 1) * lane * (0.26 + own() * 0.16);
        const pebble = unit * (0.02 + own() * 0.035);
        ctx.fillStyle = other;
        ctx.beginPath();
        traceClosedPath(ctx, blobPoints(own, { x: px, y: py, rx: pebble, ry: pebble * 0.8, points: 6, irregularity: 0.2 }));
        ctx.fill();

        if (path.length > 0) {
          // One or two loops of slack in the line before the next face.
          const from = path[path.length - 1];
          const loops = own() < 0.35 + looseness * 0.6 ? 1 : 0;
          const lift = (own() - 0.7) * unit * 0.1 * (0.5 + looseness);
          const to = { x: cx - size, y: cy + size };
          const mx = (from.x + to.x) / 2;
          const my = (from.y + to.y) / 2 + lift;
          const r = unit * (0.02 + 0.06 * looseness) * (0.8 + own() * 0.5);
          if (loops === 1) {
            for (let i = 0; i <= 6; i++) {
              const a = Math.PI / 2 - (i / 6) * TAU;
              path.push({ x: mx + Math.cos(a) * r + (i / 6 - 0.5) * r, y: my + Math.sin(a) * r });
            }
          } else {
            path.push({ x: mx, y: my });
          }
        }
        const drawn = shape.map(([x, y]) => ({
          x: x + (own() - 0.5) * 0.14 * looseness,
          y: y + (own() - 0.5) * 0.14 * looseness,
        }));
        // A mirrored face is walked backwards, so the line still runs from left to right.
        const ordered = mirrored ? drawn.map((p) => ({ x: -p.x, y: p.y })).reverse() : drawn;
        for (const p of ordered) {
          const lean = tilt * (1 - p.y) * 0.5;
          path.push({ x: cx + (p.x * Math.cos(tilt * 0.5) - lean * 0.4 * p.y + lean * 0.3) * size, y: cy + (p.y + p.x * tilt * 0.35) * size });
        }
      }
      lines.push(path);
    }
    ctx.strokeStyle = line;
    ctx.lineWidth = Math.max(0.6, unit * 0.0095 * lineWeight);
    for (const path of lines) {
      ctx.beginPath();
      traceOpenPath(ctx, path);
      ctx.stroke();
    }
    ctx.restore();
  },
};
