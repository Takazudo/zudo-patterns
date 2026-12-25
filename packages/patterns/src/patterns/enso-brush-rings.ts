import type { ParamDef, PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { createNoise2D, getParam, getStaticParamKeys, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkRand, tossLayout } from '@takazudo/zudo-patterns-sdk/illustration';
import type { Point } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const TAU = Math.PI * 2;
type Noise = (x: number, y: number) => number;

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'ringSize', label: 'Ring Size', min: 0.7, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'openGap', label: 'Open Gap', min: 0, max: 0.3, step: 0.01, defaultValue: 0.08 },
  { type: 'slider', key: 'dryness', label: 'Dryness', min: 0.1, max: 1, step: 0.05, defaultValue: 0.6 },
  granularityParam({ min: 0.8 }),
];

/** One turn of the arm: nearly a circle, ending a little outside or inside its own start. */
function ringPath(x: number, y: number, radius: number, start: number, sweep: number, drift: number, squash: number): Point[] {
  const tilt = start * 1.7;
  return Array.from({ length: 145 }, (_, i) => {
    const t = i / 144;
    const angle = start + sweep * t;
    const r = radius * (1 + drift * (t - 0.4) + squash * Math.cos(2 * angle + tilt));
    return { x: x + Math.cos(angle) * r, y: y + Math.sin(angle) * r };
  });
}

interface InkStroke {
  width: number;
  color: string;
  dryness: number;
  strands: number;
  /** Where this stroke reads the shared noise, so no two strokes split alike. */
  offset: number;
}

/**
 * A wide brush loaded with ink. Neighbouring strands read the same noise field,
 * so the hairs part in clumps, and everything is one flat fill.
 */
function inkStroke(ctx: CanvasRenderingContext2D, noise: Noise, spine: readonly Point[], stroke: InkStroke): void {
  const { width, color, dryness, strands, offset } = stroke;
  const last = spine.length - 1;
  const distance = [0];
  for (let i = 1; i <= last; i++) {
    distance.push(distance[i - 1] + Math.hypot(spine[i].x - spine[i - 1].x, spine[i].y - spine[i - 1].y));
  }
  const length = distance[last];
  const normals = spine.map((_, i) => {
    const from = spine[Math.max(0, i - 1)];
    const to = spine[Math.min(last, i + 1)];
    const span = Math.hypot(to.x - from.x, to.y - from.y) || 1;
    return { x: -(to.y - from.y) / span, y: (to.x - from.x) / span };
  });

  ctx.fillStyle = color;
  ctx.beginPath();
  for (let strand = 0; strand < strands; strand++) {
    const side = (strand / (strands - 1)) * 2 - 1;
    const edge = side * side;
    // The brush lands at a slant with a round, soaked heel.
    const heel = width * (0.46 * (1 - Math.sqrt(1 - edge * 0.96)) + 0.16 * (side + 1) + 0.05 * noise(side * 1.6, offset));
    let run: number[] = [];
    for (let i = 0; i <= last + 1; i++) {
      let wet = i <= last && distance[i] >= heel;
      if (wet) {
        const t = distance[i] / length;
        const along = distance[i] / width;
        const hairs = noise(side * 13 + offset, along * 0.55 + offset) * 0.5 + 0.5;
        const clumps = noise(side * 2.6 - offset, along * 0.22) * 0.5 + 0.5;
        const drained = Math.max(0, (t - 0.84 + dryness * 0.6) / (0.5 + dryness * 0.32));
        wet = hairs * 0.5 + clumps * 0.5 - edge * 0.1 * drained > drained * 0.8;
      }
      if (wet) {
        run.push(i);
        continue;
      }
      if (run.length > 1) traceStrand(ctx, spine, normals, run, (side * width) / 2, (width / strands) * 0.8, distance, heel);
      run = [];
    }
  }
  ctx.fill();
}

/** One wet run of one strand: a sliver that thins out where the ink ends. */
function traceStrand(
  ctx: CanvasRenderingContext2D,
  spine: readonly Point[],
  normals: readonly Point[],
  run: readonly number[],
  offset: number,
  half: number,
  distance: readonly number[],
  heel: number,
): void {
  const count = run.length;
  const point = (k: number, way: number) => {
    const i = run[k];
    const soaked = distance[run[0]] - heel < distance[1];
    const thin = Math.min(1, soaked ? 1 : (k + 0.6) / 3, (count - k - 0.8) / Math.min(9, count * 0.6));
    // Hairs spread as the brush is pressed down, then stay parallel.
    const spread = 0.9 + 0.1 * Math.min(1, (distance[i] - heel) / (Math.abs(offset) + 1));
    const side = offset * spread + way * half * thin;
    // Start exactly at the heel, not at the next spine point, to keep its outline smooth.
    const back = k === 0 && soaked && i > 0 ? (distance[i] - heel) / (distance[i] - distance[i - 1]) : 0;
    const before = spine[Math.max(0, i - 1)];
    return [
      spine[i].x + (before.x - spine[i].x) * back + normals[i].x * side,
      spine[i].y + (before.y - spine[i].y) * back + normals[i].y * side,
    ] as const;
  };
  for (let k = 0; k < count; k++) {
    const [x, y] = point(k, -1);
    if (k === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  for (let k = count - 1; k >= 0; k--) ctx.lineTo(...point(k, 1));
  ctx.closePath();
}

// scheme-mode: semantic — bg + all fgColors from palette
export const ensoBrushRings: PatternGenerator = {
  name: 'enso-brush-rings',
  displayName: 'Enso Brush Rings',
  description:
    'Large zen circles, each painted in a single turn of a loaded brush: a heavy wet start, bristle streaks along the curve and a dry tail that stops short or slides past the opening.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const ringSize = getParam(options, paramDefs, 'ringSize');
    const openGap = getParam(options, paramDefs, 'openGap');
    const dryness = getParam(options, paramDefs, 'dryness');
    const granularity = getParam(options, paramDefs, 'granularity');
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const ink = contrastingColor(bg, fgColors, 7);
    const noise = createNoise2D(forkRand(rand));

    // The first ring passes through the middle, so no zoom level shows bare paper.
    const unit = Math.min(width, height) / granularity;
    const first = forkRand(rand);
    const firstR = unit * 0.38;
    const toward = first() * TAU;
    const firstX = width / 2 + Math.cos(toward) * firstR * 0.78 * ringSize;
    const firstY = height / 2 + Math.sin(toward) * firstR * 0.55 * ringSize;

    const items = tossLayout(rand, {
      width,
      height,
      granularity,
      gap: 0.02,
      accept: (x, y, r) => Math.hypot(x - firstX, y - firstY) > r + firstR,
      tiers: [
        { radius: 0.33, jitter: 0.14, fill: 1 },
        { radius: 0.15, jitter: 0.25, fill: 1 },
        { radius: 0.05, jitter: 0.4, fill: 0.22 },
      ],
    });
    items.unshift({ x: firstX, y: firstY, r: firstR, rotation: toward + 2, tier: 0, rand: first });
    for (const { x, y, r, tier, rotation, rand: own } of items) {
      const color = own() < (r === firstR ? 1 : 0.3) ? ink : fgColors[Math.floor(own() * fgColors.length)];
      const strokeWidth = r * (0.27 + own() * 0.12) * (tier === 2 ? 1.25 : 1);
      const radius = (r - strokeWidth * 0.5) * 0.96 * ringSize;
      const turn = own() < 0.8 ? 1 : -1;
      const sweep = TAU * (1.03 - openGap * (0.75 + own() * 0.5)) * turn;
      const drift = (own() < 0.7 ? -1 : 1) * (0.12 + own() * 0.12);
      inkStroke(ctx, noise, ringPath(x, y, radius, rotation, sweep, drift, 0.01 + own() * 0.03), {
        width: strokeWidth * (0.55 + 0.45 * ringSize),
        color,
        dryness: Math.min(1, dryness * (0.75 + own() * 0.4)),
        strands: Math.round(Math.max(10, Math.min(72, strokeWidth / 1.1))),
        offset: own() * 200,
      });
    }
  },
};
