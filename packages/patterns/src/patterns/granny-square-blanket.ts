import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  contrastRatio,
  darken,
  getParam,
  getStaticParamKeys,
  lerpColor,
  lighten,
  randomizeDefaults,
} from '@takazudo/zudo-patterns-sdk';
import { forkPlaces, forkRand, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'squareSize', label: 'Square Size', min: 0.75, max: 1.5, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'rounds', label: 'Rounds per Square', min: 3, max: 6, step: 1, defaultValue: 4 },
  { type: 'slider', key: 'yarnTwist', label: 'Yarn Twist', min: 0.1, max: 1, step: 0.05, defaultValue: 0.5 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;

interface Yarn {
  base: string;
  /** Outline and twist lines. */
  line: string;
  shine: string;
}

function yarnOf(color: string): Yarn {
  const dark = contrastRatio(color, '#000000') < 2.4;
  return {
    base: color,
    line: dark ? lighten(color, 0.24) : darken(color, 0.62),
    shine: lighten(color, dark ? 0.12 : 0.32),
  };
}

/** One plump treble stitch from its narrow foot to its round top. */
function drawStitch(ctx: Ctx, yarn: Yarn, foot: readonly [number, number], top: readonly [number, number], width: number, twist: number, fine: boolean): void {
  const dx = top[0] - foot[0];
  const dy = top[1] - foot[1];
  const length = Math.hypot(dx, dy);
  ctx.save();
  ctx.translate(foot[0], foot[1]);
  ctx.rotate(Math.atan2(dy, dx));
  const half = width / 2;
  ctx.beginPath();
  ctx.moveTo(0, -half * 0.62);
  ctx.bezierCurveTo(length * 0.35, -half * 0.8, length * 0.45, -half * 1.12, length * 0.78, -half * 1.08);
  ctx.bezierCurveTo(length * 1.08, -half * 0.95, length * 1.08, half * 0.95, length * 0.78, half * 1.08);
  ctx.bezierCurveTo(length * 0.45, half * 1.12, length * 0.35, half * 0.8, 0, half * 0.62);
  ctx.bezierCurveTo(-half * 0.55, half * 0.5, -half * 0.55, -half * 0.5, 0, -half * 0.62);
  ctx.closePath();
  ctx.fillStyle = yarn.base;
  ctx.fill();
  ctx.strokeStyle = yarn.line;
  ctx.lineWidth = width * 0.15;
  ctx.stroke();
  if (fine) {
    const wraps = 1 + Math.round(twist * 3);
    const slant = length * (0.24 + 0.2 * twist);
    ctx.beginPath();
    for (let i = 0; i < wraps; i++) {
      const at = length * (0.12 + (0.76 * (i + 0.5)) / wraps);
      const reach = half * (at < length * 0.3 ? 0.62 : 0.94);
      ctx.moveTo(Math.max(0, at - slant * 0.5), reach);
      ctx.bezierCurveTo(at - slant * 0.05, reach * 0.4, at + slant * 0.05, -reach * 0.4, Math.min(length * 0.94, at + slant * 0.5), -reach);
    }
    ctx.lineWidth = width * (0.075 + 0.045 * twist);
    ctx.stroke();
    if (width < 5) {
      ctx.restore();
      return;
    }
    ctx.beginPath();
    ctx.moveTo(length * 0.4, -half * 0.55);
    ctx.quadraticCurveTo(length * 0.62, -half * 0.72, length * 0.8, -half * 0.55);
    ctx.strokeStyle = yarn.shine;
    ctx.lineWidth = width * 0.12;
    ctx.stroke();
  }
  ctx.restore();
}

/** Round `k` of a square: `k` clusters of three stitches along each side, with open corners. */
function drawRound(ctx: Ctx, yarn: Yarn, k: number, inner: number, h: number, twist: number, fine: boolean, rand: Rand): void {
  const outer = inner + h;
  const pitch = (2 * (inner + h * 0.5)) / k;
  const width = Math.min(pitch * 0.315, h * 0.66);
  const jitter = Array.from({ length: k * 4 }, () => rand() - 0.5);
  for (let side = 0; side < 4; side++) {
    ctx.save();
    ctx.rotate((side * Math.PI) / 2);
    for (let i = 0; i < k; i++) {
      const lean = k === 1 ? 0 : i === 0 ? -1 : i === k - 1 ? 1 : 0;
      const centre = (i - (k - 1) / 2) * pitch + jitter[side * k + i] * h * 0.09;
      for (const d of [-1, 0, 1]) {
        const foot = [centre + d * width * 0.4, -(inner - h * 0.2)] as const;
        const top = [centre + d * width * 1.0 + lean * h * 0.16, -(outer - h * (d === 0 ? 0.17 : 0.25))] as const;
        drawStitch(ctx, yarn, foot, top, width, twist, fine);
      }
      if (fine) {
        // Plaited top edge of the cluster.
        ctx.fillStyle = yarn.shine;
        ctx.strokeStyle = yarn.line;
        ctx.lineWidth = width * 0.1;
        for (let c = -1; c <= 1; c++) {
          ctx.beginPath();
          ctx.ellipse(centre + c * width * 0.98 + lean * h * 0.16, -(outer - h * (c === 0 ? 0.1 : 0.17)), width * 0.5, h * 0.1, -0.2 + c * 0.22, 0, TAU);
          ctx.fill();
          ctx.stroke();
        }
      }
    }
    ctx.restore();
  }
}

function drawPuffFlower(ctx: Ctx, petals: Yarn, heart: Yarn, radius: number, twist: number, turn: number, fine: boolean): void {
  const count = 8;
  for (let i = 0; i < count; i++) {
    ctx.save();
    ctx.rotate(turn + (i / count) * TAU);
    drawStitch(ctx, petals, [radius * 0.2, 0], [radius * 0.94, 0], radius * 0.62, twist, fine);
    ctx.restore();
  }
  ctx.beginPath();
  ctx.arc(0, 0, radius * 0.3, 0, TAU);
  ctx.fillStyle = heart.base;
  ctx.fill();
  ctx.strokeStyle = heart.line;
  ctx.lineWidth = radius * 0.05;
  ctx.stroke();
}

interface Square {
  x: number;
  y: number;
  /** Side as a multiple of the normal square. */
  size: number;
  rand: Rand;
}

// scheme-mode: semantic — yarns from fgColors with darker twist lines, the holes show bg
export const grannySquareBlanket: PatternGenerator = {
  name: 'granny-square-blanket',
  displayName: 'Granny Square Blanket',
  description:
    'Crocheted afghan of granny squares: chunky treble clusters in coloured yarn rounds, puffy flower centres, open holes and one border yarn that joins big, medium and small squares.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const squareSize = getParam(options, paramDefs, 'squareSize');
    const rounds = Math.round(getParam(options, paramDefs, 'rounds'));
    const yarnTwist = getParam(options, paramDefs, 'yarnTwist');
    const granularity = getParam(options, paramDefs, 'granularity');
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const side = (Math.min(width, height) / granularity) * 0.36 * squareSize;
    const places = forkPlaces(rand);
    const blanket = forkRand(rand);

    // One yarn joins every square, so take one that stands out from the holes.
    const distinct = [...new Set(withoutColor(fgColors, bg))];
    const byContrast = [...distinct].sort((a, b) => contrastRatio(b, bg) - contrastRatio(a, bg));
    const joinColor = byContrast[Math.floor(blanket() * Math.min(2, byContrast.length))];
    const rest = distinct.filter((color) => color !== joinColor);
    const yarns = rest.map(yarnOf);
    if (yarns.length < 2) {
      yarns.push({ base: bg, line: lerpColor(joinColor, bg, 0.35), shine: bg }, yarnOf(lerpColor(joinColor, bg, 0.2)));
    }
    const join = yarnOf(joinColor);

    const squares: Square[] = [];
    const cols = Math.ceil(width / side / 4) + 1;
    const rows = Math.ceil(height / side / 4) + 2;
    for (let col = -cols; col <= cols; col++) {
      for (let row = -rows; row <= rows; row++) {
        const random = places(col, row);
        const [heroRoll, ...splitRolls] = Array.from({ length: 5 }, random);
        const left = col * 2 - 1;
        const top = row * 2 - 1 + (((col % 2) + 2) % 2);
        if (heroRoll < 0.26) {
          squares.push({ x: left + 1, y: top + 1, size: 2, rand: forkRand(random) });
          continue;
        }
        splitRolls.forEach((roll, i) => {
          const x = left + (i % 2);
          const y = top + Math.floor(i / 2);
          if (roll < 0.17) {
            for (let part = 0; part < 4; part++) {
              squares.push({ x: x + 0.25 + (part % 2) * 0.5, y: y + 0.25 + Math.floor(part / 2) * 0.5, size: 0.5, rand: forkRand(random) });
            }
          } else {
            squares.push({ x: x + 0.5, y: y + 0.5, size: 1, rand: forkRand(random) });
          }
        });
      }
    }

    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    for (const square of squares) {
      const x = width / 2 + square.x * side;
      const y = height / 2 + square.y * side;
      const half = (square.size * side) / 2;
      if (x + half < 0 || x - half > width || y + half < 0 || y - half > height) continue;
      const random = square.rand;
      const count = square.size === 2 ? rounds * 2 - 1 : square.size === 1 ? rounds : Math.max(2, Math.round(rounds / 2));
      const h = half / (count + 0.42);
      const hole = h * 0.42;
      const fine = h > 5;

      const start = Math.floor(random() * yarns.length);
      const step = 1 + Math.floor(random() * Math.max(1, yarns.length - 1));
      const colorsUsed = 2 + Math.floor(random() * 2);
      const flowerRoll = random();
      const turn = random() * TAU;
      const yarnAt = (k: number) => yarns[(start + ((k - 1) % Math.max(2, colorsUsed)) * step) % yarns.length];

      ctx.save();
      ctx.translate(x, y);
      const flowerRounds = flowerRoll < 0.3 && square.size > 0.5 ? (square.size === 2 ? 2 : 1) : 0;
      if (flowerRounds > 0) {
        drawPuffFlower(ctx, yarnAt(1), yarnAt(2), hole + h * (flowerRounds + 0.12), yarnTwist, turn, fine);
      }
      for (let k = flowerRounds + 1; k <= count; k++) {
        drawRound(ctx, k === count ? join : yarnAt(k), k, hole + (k - 1) * h, h, yarnTwist, fine, random);
      }
      ctx.restore();
    }
  },
};
