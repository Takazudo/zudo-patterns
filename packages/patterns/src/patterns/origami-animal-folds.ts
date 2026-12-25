import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getParam, getStaticParamKeys, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkRand, tossLayout, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'animalSize', label: 'Animal Size', min: 0.8, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'facets', label: 'Facets (few to many)', min: 0.2, max: 1, step: 0.05, defaultValue: 0.5 },
  { type: 'slider', key: 'paperPrint', label: 'Printed Paper', min: 0.2, max: 1, step: 0.05, defaultValue: 0.7 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];

const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);

/** One flat piece of the folded sheet. */
interface Facet {
  /** p: printed side, w: plain side, d: printed side in deep shadow */
  side: string;
  /** The way the facet looks, in eighths of a turn from the right, clockwise; null is flat. */
  faces: number | null;
  points: Dot[];
}

interface Animal {
  facets: Facet[];
  eyes: Dot[];
}

/**
 * Animals are written as facets from back to front: the side of the paper, the
 * way it looks, then its corners. The light comes from the upper left, so
 * "p5" is the brightest printed facet and "p1" the darkest.
 */
function fold(lines: string, eyes: readonly Dot[] = []): Animal {
  const facets = lines
    .trim()
    .split('\n')
    .map((text) => {
      const [kind, ...corners] = text.trim().split(/\s+/);
      return {
        side: kind[0],
        faces: kind.length > 1 ? Number(kind.slice(1)) : null,
        points: corners.map((corner) => corner.split(',').map(Number) as unknown as Dot),
      };
    });
  return { facets, eyes: [...eyes] };
}

const CRANE = fold(`
  w4 -0.2,0.16 0.0,0.14 -0.42,-0.86
  w0 0.0,0.14 0.2,0.1 -0.42,-0.86
  p7 0.3,0.2 0.12,0.28 0.98,-0.5
  p2 0.12,0.28 0.04,0.44 0.98,-0.5
  p5 -0.3,0.2 -0.12,0.28 -0.8,-0.56
  p2 -0.12,0.28 -0.04,0.44 -0.8,-0.56
  p6 -0.8,-0.56 -0.71,-0.43 -1.04,-0.3
  p3 -0.32,0.18 0.02,0.18 0.02,0.52
  p1 0.02,0.18 0.34,0.18 0.02,0.52
  p5 -0.32,0.19 0.0,0.2 0.32,-0.96
  p0 0.0,0.2 0.34,0.19 0.32,-0.96
`);

const FOX = fold(
  `
  p1 0.4,0.95 0.98,0.82 0.72,0.46
  p7 0.4,0.95 0.72,0.46 0.6,0.36
  w6 0.72,0.46 0.98,0.82 0.96,0.08
  w4 0.6,0.36 0.72,0.46 0.96,0.08
  p7 -0.08,-0.2 0.5,0.5 0.12,0.3
  p2 0.12,0.3 0.5,0.5 0.52,0.95 0.02,0.95
  p5 0.12,0.3 0.02,0.95 -0.22,0.62
  p0 -0.08,-0.2 0.12,0.3 -0.22,0.62 -0.24,-0.05
  w4 -0.48,-0.15 -0.18,-0.2 -0.42,0.95
  w1 -0.18,-0.2 -0.2,0.62 -0.14,0.95 -0.42,0.95
  p5 -0.76,-0.5 -0.66,-0.98 -0.44,-0.62
  p0 -0.66,-0.98 -0.44,-0.62 -0.52,-0.58
  p7 0.16,-0.5 0.06,-0.98 -0.16,-0.62
  p3 0.06,-0.98 -0.16,-0.62 -0.08,-0.58
  p4 -0.76,-0.5 -0.44,-0.62 -0.3,0.02
  p0 0.16,-0.5 -0.16,-0.62 -0.3,0.02
  p6 -0.44,-0.62 -0.16,-0.62 -0.3,0.02
  w4 -0.76,-0.5 -0.47,-0.3 -0.3,0.02
  w1 0.16,-0.5 -0.13,-0.3 -0.3,0.02
  d2 -0.37,-0.09 -0.23,-0.09 -0.3,0.03
`,
  [[-0.47, -0.4], [-0.13, -0.4]],
);

const ELEPHANT = fold(
  `
  d2 0.04,0.3 0.26,0.3 0.2,0.78 0.06,0.78
  d2 0.34,0.3 0.54,0.3 0.46,0.78 0.32,0.78
  p1 0.88,-0.32 1.04,0.18 0.95,0.2
  p5 -0.2,-0.52 0.32,-0.62 0.06,0.36
  p6 0.32,-0.62 0.86,-0.36 0.48,0.34
  p2 0.32,-0.62 0.48,0.34 0.06,0.36
  p0 0.86,-0.36 0.94,0.2 0.48,0.34
  p4 0.48,0.34 0.72,0.26 0.52,0.86
  p0 0.72,0.26 0.94,0.2 0.88,0.86 0.52,0.86
  p4 -0.36,0.1 -0.1,0.3 -0.32,0.86
  p1 -0.1,0.3 0.1,0.36 0.0,0.86 -0.32,0.86
  p5 -0.12,-0.54 -0.56,-0.62 -0.82,-0.2
  p3 -0.12,-0.54 -0.82,-0.2 -0.58,0.12 -0.3,0.14
  p4 -0.82,-0.2 -0.99,0.42 -0.8,0.46
  p1 -0.82,-0.2 -0.8,0.46 -0.6,0.1
  p6 -0.99,0.42 -0.8,0.46 -0.78,0.7 -0.96,0.66
  p2 -0.96,0.66 -0.78,0.7 -0.62,0.56 -0.64,0.72 -0.8,0.86
  w5 -0.62,0.06 -0.48,0.12 -0.76,0.32
  p6 -0.44,-0.5 0.12,-0.44 -0.16,-0.06
  p1 0.12,-0.44 0.06,0.02 -0.12,0.26 -0.16,-0.06
  p4 -0.44,-0.5 -0.16,-0.06 -0.12,0.26 -0.4,0.0
`,
  [[-0.62, -0.2]],
);

const WHALE = fold(
  `
  p5 0.56,0.02 0.42,-0.62 0.7,-0.36
  p0 0.56,0.02 0.7,-0.36 1.02,-0.54
  d1 0.02,0.1 0.34,0.1 0.3,0.62
  w5 -0.98,0.02 -0.2,0.12 -0.6,0.4
  w2 -0.6,0.4 -0.2,0.12 0.08,0.46
  w1 -0.2,0.12 0.64,0.06 0.08,0.46
  p4 -0.98,0.02 -0.62,-0.42 -0.2,0.12
  p6 -0.62,-0.42 0.04,-0.46 -0.2,0.12
  p7 0.04,-0.46 0.4,-0.2 -0.2,0.12
  p1 0.4,-0.2 0.64,0.06 -0.2,0.12
  p3 -0.28,0.14 0.06,0.12 -0.08,0.6
`,
  [[-0.66, -0.06]],
);

const FROG = fold(
  `
  p4 -0.34,-0.32 -0.88,-0.62 -0.44,-0.06
  p6 -0.88,-0.62 -0.62,-0.42 -1.0,-0.3
  p7 0.34,-0.32 0.88,-0.62 0.44,-0.06
  p1 0.88,-0.62 0.62,-0.42 1.0,-0.3
  p5 -0.42,0.42 -0.98,0.02 -0.72,0.62
  p2 -0.72,0.62 -0.42,0.42 -0.2,0.62 -0.56,0.76
  p3 -0.72,0.62 -0.56,0.76 -0.98,0.98
  p6 0.42,0.42 0.98,0.02 0.72,0.62
  p1 0.72,0.62 0.42,0.42 0.2,0.62 0.56,0.76
  p0 0.72,0.62 0.56,0.76 0.98,0.98
  p4 0,-0.3 -0.38,-0.34 -0.54,0.34
  p0 0,-0.3 0.38,-0.34 0.54,0.34
  p5 0,-0.3 -0.54,0.34 0,0.68
  p1 0,-0.3 0.54,0.34 0,0.68
  p5 -0.3,-0.52 -0.4,-0.82 -0.1,-0.66
  p7 0.3,-0.52 0.4,-0.82 0.1,-0.66
  p5 0,-0.92 -0.42,-0.36 0,-0.12
  p1 0,-0.92 0.42,-0.36 0,-0.12
`,
  [[-0.27, -0.66], [0.27, -0.66]],
);

const HARE = fold(
  `
  p0 -0.02,-0.36 0.28,-1.0 0.16,-0.24
  w6 0.74,0.46 1.0,0.36 0.94,0.7
  w2 0.74,0.46 0.94,0.7 0.72,0.72
  p6 -0.14,0.0 0.26,-0.22 0.26,0.3
  p7 0.26,-0.22 0.82,0.4 0.26,0.3
  p4 -0.14,0.0 0.26,0.3 -0.02,0.7
  p5 0.26,0.3 0.62,0.36 0.1,0.86
  p1 0.62,0.36 0.82,0.4 0.84,0.86 0.1,0.86
  w5 -0.18,0.0 -0.04,0.62 -0.24,0.5
  p4 -0.2,0.1 -0.24,0.86 -0.42,0.86
  p1 -0.2,0.1 -0.02,0.6 -0.08,0.86 -0.24,0.86
  p5 -0.7,-0.12 -0.34,-0.42 -0.24,-0.02
  p7 -0.34,-0.42 0.14,-0.3 -0.24,-0.02
  w2 -0.7,-0.12 -0.24,-0.02 -0.34,0.12
  p1 -0.24,-0.02 0.14,-0.3 0.02,0.1 -0.34,0.12
  w4 -0.3,-0.38 -0.12,-1.06 -0.12,-0.36
  p0 -0.12,-0.36 -0.12,-1.06 0.06,-0.32
`,
  [[-0.36, -0.2]],
);

const FISH = fold(
  `
  p5 0.42,0.0 1.0,-0.5 0.76,0.0
  p1 0.42,0.0 0.76,0.0 1.0,0.5
  w6 -0.16,-0.5 0.36,-0.72 0.3,-0.2
  w2 -0.16,0.5 0.3,0.66 0.3,0.2
  p5 -0.94,0.02 -0.42,-0.36 -0.42,0.02
  p2 -0.94,0.02 -0.42,0.02 -0.42,0.36
  w6 -0.42,-0.36 -0.12,-0.56 -0.12,0.0 -0.42,0.02
  w1 -0.42,0.36 -0.12,0.56 -0.12,0.0 -0.42,0.02
  p6 -0.12,-0.56 0.22,-0.3 -0.12,0.0
  p7 0.22,-0.3 0.54,0.0 -0.12,0.0
  p3 -0.12,0.56 0.22,0.3 -0.12,0.0
  p1 0.22,0.3 0.54,0.0 -0.12,0.0
  p4 -0.16,0.06 0.18,0.0 0.1,0.3
`,
  [[-0.62, -0.08]],
);

const BUTTERFLY = fold(`
  p5 -0.04,0.06 -0.5,0.9 -0.72,0.34
  p2 -0.04,0.06 -0.1,0.62 -0.5,0.9
  p7 0.04,0.06 0.5,0.9 0.72,0.34
  p1 0.04,0.06 0.1,0.62 0.5,0.9
  w5 -0.04,-0.1 -0.98,-0.74 -1.0,-0.1
  p4 -0.04,-0.1 -1.0,-0.1 -0.76,0.34
  p6 -0.04,-0.1 -0.42,-0.62 -0.98,-0.74
  w7 0.04,-0.1 0.98,-0.74 1.0,-0.1
  p0 0.04,-0.1 1.0,-0.1 0.76,0.34
  p7 0.04,-0.1 0.42,-0.62 0.98,-0.74
  d4 0,-0.4 -0.08,-0.1 0,0.6
  d0 0,-0.4 0.08,-0.1 0,0.6
  d6 0,-0.36 -0.2,-0.72 -0.14,-0.74
  d6 0,-0.36 0.2,-0.72 0.14,-0.74
`);

const SWAN = fold(
  `
  p2 -0.6,0.34 0.9,0.1 0.36,0.66 -0.24,0.66
  p5 -0.6,0.34 0.04,0.14 -0.24,0.66
  w5 0.0,0.26 0.5,-0.66 0.42,0.16
  w0 0.42,0.16 0.5,-0.66 0.72,-0.2 0.94,0.08
  p6 -0.28,0.18 0.3,-0.5 0.24,0.3
  p1 0.24,0.3 0.3,-0.5 0.62,0.22
  p4 -0.62,0.36 -0.5,-0.52 -0.36,-0.42
  p1 -0.62,0.36 -0.36,-0.42 -0.26,0.24
  p5 -0.66,-0.66 -0.42,-0.74 -0.48,-0.46
  p1 -0.42,-0.74 -0.3,-0.5 -0.36,-0.4 -0.5,-0.5
  d3 -0.66,-0.66 -0.94,-0.44 -0.55,-0.52
`,
  [[-0.5, -0.61]],
);

const CAT = fold(
  `
  p7 0.36,0.86 0.92,0.5 0.86,0.86
  p1 0.92,0.5 0.86,0.86 1.0,0.82
  p5 0.92,0.5 0.74,-0.02 1.02,0.3
  p6 -0.06,-0.1 0.36,0.12 0.0,0.4
  p7 0.36,0.12 0.62,0.86 0.0,0.4
  p2 0.0,0.4 0.62,0.86 0.02,0.86
  p4 -0.36,-0.1 -0.06,-0.1 0.0,0.4 -0.38,0.86
  p1 0.0,0.4 0.02,0.86 -0.38,0.86
  w4 -0.4,-0.08 -0.12,-0.08 -0.28,0.42
  p4 -0.72,-0.42 -0.7,-0.96 -0.42,-0.68
  p7 0.2,-0.42 0.18,-0.96 -0.1,-0.68
  p5 -0.72,-0.42 -0.42,-0.68 -0.26,-0.4
  p0 0.2,-0.42 -0.1,-0.68 -0.26,-0.4
  p6 -0.42,-0.68 -0.1,-0.68 -0.26,-0.4
  p3 -0.72,-0.42 -0.26,-0.4 -0.26,-0.02
  p1 0.2,-0.42 -0.26,-0.4 -0.26,-0.02
  w5 -0.38,-0.2 -0.14,-0.2 -0.26,-0.02
`,
  [[-0.46, -0.36], [-0.06, -0.36]],
);

const ANIMALS = [CRANE, FOX, ELEPHANT, WHALE, FROG, HARE, FISH, BUTTERFLY, SWAN, CAT];

interface Paper {
  color: string;
  plain: string;
  mark: string;
  ink: string;
  pale: string;
  /** Which print, or -1 for paper in one colour. */
  print: number;
  /** Strength of the print, 0 to 1. */
  strength: number;
}

const PRINTS = 6;
/** Fill the unit circle and a little more with a print. `step` is the distance between two motifs. */
function printPaper(ctx: Ctx, kind: number, color: string, second: string, step: number, reach: number) {
  ctx.fillStyle = color;
  ctx.strokeStyle = color;
  const n = Math.ceil(reach / step);
  ctx.beginPath();
  if (kind === 0) {
    // Dots
    for (let row = -n * 2; row <= n * 2; row++) {
      for (let col = -n; col <= n; col++) {
        const [x, y] = [(col + (row & 1) * 0.5) * step, row * step * 0.5];
        ctx.moveTo(x + step * 0.19, y);
        ctx.arc(x, y, step * 0.19, 0, TAU);
      }
    }
    ctx.fill();
  } else if (kind === 1) {
    // Waves: rows of overlapping scales
    ctx.lineWidth = step * 0.1;
    for (let row = -n * 3; row <= n * 3; row++) {
      for (let col = -n; col <= n; col++) {
        const [x, y] = [(col + (row & 1) * 0.5) * step * 1.2, row * step * 0.3];
        for (const r of [0.6, 0.3]) {
          ctx.moveTo(x - step * r, y);
          ctx.arc(x, y, step * r, Math.PI, TAU);
        }
      }
    }
    ctx.stroke();
  } else if (kind === 2) {
    // Stripes, a wide one and a narrow one
    for (let col = -n; col <= n; col++) {
      ctx.rect(col * step, -reach, step * 0.34, reach * 2);
      ctx.rect((col + 0.56) * step, -reach, step * 0.1, reach * 2);
    }
    ctx.fill();
  } else if (kind === 3) {
    // Checks
    const s = step * 0.62;
    const m = Math.ceil(reach / s);
    for (let row = -m; row <= m; row++) for (let col = -m; col <= m; col++) if ((row + col) % 2 === 0) ctx.rect(col * s, row * s, s, s);
    ctx.fill();
  } else if (kind === 4) {
    // Blossoms
    for (const [paint, petal] of [[color, true], [second, false]] as const) {
      ctx.fillStyle = paint;
      ctx.beginPath();
      for (let row = -n; row <= n; row++) {
        for (let col = -n; col <= n; col++) {
          const [x, y] = [(col + (row & 1) * 0.5) * step * 1.25, row * step * 1.05];
          for (let i = 0; i < (petal ? 5 : 1); i++) {
            const [px, py, r] = petal ? [x + Math.cos((i / 5) * TAU + row) * step * 0.24, y + Math.sin((i / 5) * TAU + row) * step * 0.24, step * 0.18] : [x, y, step * 0.11];
            ctx.moveTo(px + r, py);
            ctx.arc(px, py, r, 0, TAU);
          }
        }
      }
      ctx.fill();
    }
  } else {
    // Arrow feathers
    for (let col = -n; col <= n; col++) {
      for (let row = -n; row <= n; row++) {
        const [x, y, h] = [col * step, (row + (col & 1) * 0.5) * step, step * 0.5];
        ctx.moveTo(x, y);
        ctx.lineTo(x + step * 0.5, y + step * 0.3);
        ctx.lineTo(x + step, y);
        ctx.lineTo(x + step, y + h);
        ctx.lineTo(x + step * 0.5, y + step * 0.3 + h);
        ctx.lineTo(x, y + h);
        ctx.closePath();
      }
    }
    ctx.fill();
  }
}

function tonedBy(color: string, light: number, paper: Paper): string {
  return light >= 0 ? lerpColor(color, paper.pale, light * 0.52) : lerpColor(color, paper.ink, -light * 0.55);
}

function tracePoints(ctx: Ctx, points: readonly Dot[]) {
  ctx.beginPath();
  for (const point of points) ctx.lineTo(...point);
  ctx.closePath();
}

/** Light on a facet that looks `faces` eighths round on a sheet turned by `turn`. */
function lightOn(faces: number | null, turn: number, mirror: boolean): number {
  if (faces === null) return 0;
  const own = (mirror ? 4 - faces : faces) * (TAU / 8) + turn;
  return Math.cos(own - TAU * 0.64);
}

/** Split a facet from a corner to the middle of the far side, like one more crease. */
function crease(facet: Facet, roll: number): Facet[] {
  const { points, faces } = facet;
  if (points.length !== 3 || faces === null) return [facet];
  const sides = points.map((point, i) => Math.hypot(point[0] - points[(i + 1) % 3][0], point[1] - points[(i + 1) % 3][1]));
  const long = sides.indexOf(Math.max(...sides));
  const [a, b, c] = [points[long], points[(long + 1) % 3], points[(long + 2) % 3]];
  const t = 0.42 + roll * 0.16;
  const middle: Dot = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
  return [
    { ...facet, faces: faces - 0.75, points: [a, middle, c] },
    { ...facet, faces: faces + 0.75, points: [middle, b, c] },
  ];
}

function drawAnimal(ctx: Ctx, animal: Animal, paper: Paper, facets: number, pixel: number, turn: number, mirror: boolean, random: Rand) {
  const { ink, pale, color, plain, mark } = paper;
  // Shadow on the table, always down to the right
  const [cos, sin] = [Math.cos(turn), Math.sin(turn)];
  const [sx, sy] = [0.075, 0.1];
  ctx.save();
  ctx.translate((sx * cos + sy * sin) * (mirror ? -1 : 1), -sx * sin + sy * cos);
  ctx.fillStyle = withAlpha(ink, 0.24);
  ctx.beginPath();
  for (const { points } of animal.facets) {
    // Same winding everywhere, so overlaps do not cancel out
    const area = points.reduce((sum, [x, y], i) => sum + x * points[(i + 1) % points.length][1] - points[(i + 1) % points.length][0] * y, 0);
    const own = area < 0 ? [...points].reverse() : points;
    own.forEach((point, i) => (i === 0 ? ctx.moveTo(...point) : ctx.lineTo(...point)));
    ctx.closePath();
  }
  ctx.fill();
  ctx.restore();

  ctx.lineJoin = 'round';
  for (const base of animal.facets) {
    const [first, second, third, spin] = [random(), random(), random(), random()];
    let parts = first < facets * 1.1 ? crease(base, second) : [base];
    if (facets > 0.55) parts = parts.flatMap((part, i) => (third < (facets - 0.5) * 1.7 && pixel > 26 ? crease(part, (second + i * 0.4) % 1) : [part]));
    for (const { side, faces, points } of parts) {
      const light = lightOn(faces, turn, mirror);
      const own = side === 'w' ? tonedBy(plain, light * 0.62 - 0.12, paper) : side === 'd' ? tonedBy(lerpColor(color, ink, 0.45), light * 0.5, paper) : tonedBy(color, light, paper);
      ctx.fillStyle = own;
      ctx.strokeStyle = own;
      ctx.lineWidth = 0.012;
      tracePoints(ctx, points);
      ctx.fill();
      ctx.stroke();
      if (side === 'p' && paper.print >= 0) {
        // The print turns with the paper from fold to fold.
        const cx = points.reduce((sum, [x]) => sum + x, 0) / points.length;
        const cy = points.reduce((sum, [, y]) => sum + y, 0) / points.length;
        const reach = Math.max(...points.map(([x, y]) => Math.hypot(x - cx, y - cy)));
        ctx.save();
        ctx.clip();
        ctx.translate(cx, cy);
        ctx.rotate((base.faces ?? 0) * 0.4 + spin * 0.3);
        const tone = lerpColor(own, tonedBy(mark, light, paper), 0.22 + paper.strength * 0.4);
        printPaper(ctx, paper.print, tone, own, Math.max(0.17, 7 / pixel), reach);
        ctx.restore();
      }
    }
    // The edge of the fold catches the light.
    ctx.strokeStyle = withAlpha(side(base) ? pale : ink, side(base) ? 0.6 : 0.2);
    ctx.lineWidth = Math.max(0.012, 0.7 / pixel);
    tracePoints(ctx, base.points);
    ctx.stroke();
  }
  for (const [x, y] of animal.eyes) {
    ctx.fillStyle = contrastingColor(color, [ink, pale], 2.2);
    ctx.beginPath();
    ctx.arc(x, y, 0.045, 0, TAU);
    ctx.fill();
  }
}

const side = (facet: Facet) => facet.side !== 'w';

/** A square sheet with the creases of an unfolded model and one corner turned over. */
function drawSheet(ctx: Ctx, paper: Paper, pixel: number, turn: number, random: Rand) {
  const { ink, pale, color, plain } = paper;
  const [kind, corner, up] = rolls(random, 3);
  const s = 0.72;
  const f = 0.5 + corner * 0.34;
  const [cos, sin] = [Math.cos(turn), Math.sin(turn)];
  const outline: Dot[] = [[-s, -s], [s, -s], [s, s - f], [s - f, s], [-s, s]];
  const face = up < 0.5 ? color : plain;
  ctx.save();
  ctx.translate(0.05 * cos + 0.065 * sin, -0.05 * sin + 0.065 * cos);
  ctx.fillStyle = withAlpha(ink, 0.24);
  tracePoints(ctx, outline);
  ctx.fill();
  ctx.restore();
  ctx.fillStyle = face;
  tracePoints(ctx, outline);
  ctx.fill();
  ctx.save();
  ctx.clip();
  if (up < 0.5 && paper.print >= 0) printPaper(ctx, paper.print, lerpColor(color, paper.mark, 0.22 + paper.strength * 0.4), color, Math.max(0.24, 7 / pixel), 1.05);
  // Pairs of folds: flat tones on either side, then the crease lines
  const tone = withAlpha(contrastingColor(face, [ink, pale], 2), 0.1);
  ctx.fillStyle = tone;
  for (const shape of [[[0, 0], [s, -s], [s, 0]], [[0, 0], [0, s], [s, s]], [[0, 0], [-s, 0], [-s, s]], [[0, 0], [0, -s], [-s, -s]]] as Dot[][]) {
    tracePoints(ctx, shape);
    ctx.fill();
  }
  const t = s * 0.414;
  const lines: Dot[][] = [[[-s, -s], [s, s]], [[s, -s], [-s, s]], [[-s, 0], [s, 0]], [[0, -s], [0, s]]];
  if (kind < 0.6) lines.push([[-s, -s], [t, 0], [s, s]], [[-s, -s], [0, t], [s, s]], [[s, -s], [-t, 0], [-s, s]], [[s, -s], [0, t], [-s, s]]);
  else lines.push([[-s, -s / 2], [s, -s / 2]], [[-s, s / 2], [s, s / 2]], [[-s / 2, -s], [-s / 2, s]], [[s / 2, -s], [s / 2, s]]);
  for (const [color2, by] of [[withAlpha(ink, 0.32), 0.008], [withAlpha(pale, 0.85), -0.006]] as const) {
    ctx.strokeStyle = color2;
    ctx.lineWidth = Math.max(0.014, 0.8 / pixel);
    ctx.beginPath();
    for (const points of lines) points.forEach(([x, y], i) => (i === 0 ? ctx.moveTo(x + by, y + by) : ctx.lineTo(x + by, y + by)));
    ctx.stroke();
  }
  ctx.restore();
  // Turned corner
  const back = up < 0.5 ? plain : color;
  ctx.fillStyle = withAlpha(ink, 0.22);
  tracePoints(ctx, [[s, s - f], [s - f, s], [s - f - 0.03, s - f - 0.05]]);
  ctx.fill();
  ctx.fillStyle = tonedBy(back, 0.15, paper);
  tracePoints(ctx, [[s, s - f], [s - f, s], [s - f, s - f]]);
  ctx.fill();
  if (up >= 0.5 && paper.print >= 0) {
    ctx.save();
    ctx.clip();
    ctx.translate(s - f * 0.7, s - f * 0.7);
    printPaper(ctx, paper.print, lerpColor(color, paper.mark, 0.22 + paper.strength * 0.4), color, Math.max(0.2, 7 / pixel), f);
    ctx.restore();
  }
}

/** A small folded star, boat or heart. */
function drawTrinket(ctx: Ctx, paper: Paper, turn: number, random: Rand) {
  const kind = random();
  if (kind < 0.42) {
    // Boat
    const boat = fold(`
      w5 0,-0.8 -0.42,0.1 0,0.16
      w0 0,-0.8 0,0.16 0.42,0.1
      p5 -1,0 0,0.16 -0.5,0.62
      p2 -0.5,0.62 0,0.16 0.5,0.62
      p0 1,0 0,0.16 0.5,0.62
    `);
    drawAnimal(ctx, boat, { ...paper, print: -1 }, 0, 10, turn, false, random);
    return;
  }
  const points = kind < 0.74 ? 5 : 4;
  for (let i = 0; i < points; i++) {
    const at = (k: number, r: number): Dot => [Math.cos((k / points) * TAU - TAU / 4) * r, Math.sin((k / points) * TAU - TAU / 4) * r];
    const inner = points === 5 ? 0.46 : 0.34;
    for (const [tip, waist] of [[i, i - 0.5], [i, i + 0.5]]) {
      const faces = ((tip + waist) / 2 / points) * 8 - 2;
      ctx.fillStyle = tonedBy(paper.color, lightOn(faces, turn, false), paper);
      tracePoints(ctx, [[0, 0], at(tip, 1), at(waist, inner)]);
      ctx.fill();
    }
  }
}

// scheme-mode: semantic — one foreground colour per sheet, a second one for its print, pale plain sides
export const origamiAnimalFolds: PatternGenerator = {
  name: 'origami-animal-folds',
  displayName: 'Origami Animal Folds',
  description:
    'Folded paper animals made of clear facets: crane, fox, elephant, whale, frog, hare, fish, butterfly, swan and cat, in plain and printed paper, between flat sheets that still show their creases. Origami, chiyogami, low poly, triangles, papercraft.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const animalSize = getParam(options, paramDefs, 'animalSize');
    const facets = getParam(options, paramDefs, 'facets');
    const paperPrint = getParam(options, paramDefs, 'paperPrint');
    const granularity = getParam(options, paramDefs, 'granularity');

    const byLight = [bg, ...fgColors].sort((a, b) => contrastRatio(b, '#000000') - contrastRatio(a, '#000000'));
    const pale = byLight[0];
    const ink = byLight[byLight.length - 1];
    const strong = fgColors.filter((color) => contrastRatio(color, bg) >= 1.5 && color !== ink && color !== pale);
    const colours = strong.length > 0 ? strong : withoutColor(fgColors, bg);
    const dark = contrastRatio(bg, '#000000') < 4;

    const unit = Math.min(width, height) / granularity;
    const first = Math.floor(rand() * ANIMALS.length);
    const items = tossLayout(rand, {
      width,
      height,
      granularity,
      gap: 0.012,
      tiers: [
        { radius: 0.236 * animalSize, jitter: 0.1 },
        { radius: 0.138 * animalSize, jitter: 0.14 },
        { radius: 0.085 * animalSize, jitter: 0.12, fill: 0.7 },
        { radius: 0.03, jitter: 0.4, fill: 0.45 },
      ],
    });
    // Neighbours on the plane are different animals wherever the canvas ends.
    for (const { x, y, r, rotation, tier, rand: random } of items) {
      const [kind, tint, second, printed, print, flip] = rolls(random, 6);
      const [cx, cy] = [Math.floor((x - width / 2) / unit / 0.44), Math.floor((y - height / 2) / unit / 0.44)];
      const turnTo = (list: number, step: number) => (((cx * step + cy * (step + 1) + tier * 2) % list) + list) % list;
      const color = colours[(turnTo(colours.length, 1) + (tier === 3 || tint < 0.15 ? Math.floor(tint * 97) : 0)) % colours.length];
      const others = withoutColor(colours, color);
      const paper: Paper = {
        color,
        plain: dark ? lerpColor(pale, color, 0.1) : lerpColor(contrastRatio(pale, bg) < 1.08 ? lerpColor(pale, color, 0.16) : pale, color, 0.06),
        mark: second < 0.72 ? lerpColor(color, contrastingColor(color, [pale, ink], 1.9), 0.75) : contrastingColor(color, [pick(others, second * 3.5 - 2.52), pale, ink], 1.3),
        ink,
        pale,
        print: printed < 0.1 + paperPrint * 0.72 ? Math.floor(print * PRINTS) : -1,
        strength: paperPrint,
      };
      const own = forkRand(random);
      const turn = tier === 3 ? rotation : (rotation / TAU - 0.5) * (tier === 0 ? 0.5 : 0.8);
      const mirror = flip < 0.5;
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(turn);
      ctx.scale(r, r);
      if (tier === 3) {
        if (r > 4.5) drawTrinket(ctx, paper, turn, own);
      } else if ((tier === 1 && kind < 0.24) || (tier === 2 && kind < 0.42)) {
        drawSheet(ctx, paper, r, turn, own);
      } else {
        const index = (first + turnTo(ANIMALS.length, 3)) % ANIMALS.length;
        ctx.scale(mirror ? -1 : 1, 1);
        drawAnimal(ctx, ANIMALS[index], paper, facets, r, turn, mirror, own);
      }
      ctx.restore();
    }
  },
};
