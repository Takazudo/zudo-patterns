import type { ParamDef, PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, createNoise2D, createRandom, getParam, getStaticParamKeys, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkRand, paintBlend } from '@takazudo/zudo-patterns-sdk/illustration';
import type { Point } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

type Noise = (x: number, y: number) => number;

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'strokeWidth', label: 'Stroke Width', min: 0.3, max: 0.8, step: 0.05, defaultValue: 0.55 },
  { type: 'slider', key: 'dryness', label: 'Dryness', min: 0, max: 1, step: 0.05, defaultValue: 0.5 },
  { type: 'slider', key: 'wobble', label: 'Wobble', min: 0, max: 1, step: 0.05, defaultValue: 0.35 },
  granularityParam({ min: 0.6 }),
];

/** Distance between two bands of one direction, as a share of the canvas's short side. */
const PITCH = 0.29;

interface Band {
  vertical: boolean;
  /** Place across the bands, measured from the canvas centre. */
  at: number;
  width: number;
  color: string;
  seed: number;
}

interface DryStroke {
  width: number;
  color: string;
  dryness: number;
  strands: number;
  /** Where this stroke reads the shared noise, so no two strokes split alike. */
  offset: number;
}

/**
 * A flat brush with too little paint. The hairs read one noise field, so the
 * streaks run in clumps, and the whole stroke is one fill, so it can be see-through.
 */
function dryStroke(ctx: CanvasRenderingContext2D, noise: Noise, spine: readonly Point[], stroke: DryStroke): void {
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
    // Every hair touches down and lifts off at its own place, which gives the ragged ends.
    const heel = width * (0.16 + 0.16 * noise(side * 9, offset) + 0.08 * noise(side * 2, -offset));
    let run: number[] = [];
    for (let i = 0; i <= last + 1; i++) {
      let wet = i <= last && distance[i] >= heel;
      if (wet) {
        const t = distance[i] / length;
        const along = distance[i] / width;
        const hairs = noise(side * 13 + offset, along * 0.55 + offset) * 0.5 + 0.5;
        const clumps = noise(side * 2.6 - offset, along * 0.22) * 0.5 + 0.5;
        const drained = 0.08 + dryness * (0.27 + 0.3 * t) + Math.max(0, (t - 0.86 + 0.08 * hairs) * 4.5);
        wet = hairs * 0.72 + clumps * 0.28 > drained + edge * 0.1 * dryness;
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

// scheme-mode: semantic — bg, two fg colours for the bands, one for the thin stripes
export const dryBrushPlaid: PatternGenerator = {
  name: 'dry-brush-plaid',
  displayName: 'Dry Brush Plaid',
  description:
    'Hand-painted gingham plaid: broad up-and-down and side-to-side strokes of a dry brush, with visible bristle streaks, ragged stroke ends and deeper squares where two bands cross.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const strokeWidth = getParam(options, paramDefs, 'strokeWidth');
    const dryness = getParam(options, paramDefs, 'dryness');
    const wobble = getParam(options, paramDefs, 'wobble');
    const granularity = getParam(options, paramDefs, 'granularity');
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const noise = createNoise2D(forkRand(rand));
    const pick = forkRand(rand);
    const seed = Math.floor(pick() * 4294967296);

    const visible = fgColors.filter((color) => contrastRatio(bg, color) >= 1.8);
    const colors = visible.length > 0 ? visible : [contrastingColor(bg, fgColors)];
    const main = colors[0];
    const cross = pick() < 0.45 ? main : colors[1 % colors.length];
    const stripe = colors[2 % colors.length];

    const unit = Math.min(width, height) / granularity;
    const pitch = PITCH * unit;
    const shiftX = (pick() - 0.5) * pitch * 0.5;
    const shiftY = (pick() - 0.5) * pitch * 0.5;

    const bandsAlong = (vertical: boolean): Band[] => {
      const reach = Math.ceil((vertical ? width : height) / 2 / pitch) + 1;
      const bands: Band[] = [];
      for (let i = -reach; i <= reach; i++) {
        const bandSeed = (seed + Math.imul(i, 0x9e3779b1) + (vertical ? 0x51ed270b : 0)) >>> 0;
        const own = createRandom(bandSeed);
        const at = (vertical ? shiftX : shiftY) + i * pitch + (own() - 0.5) * pitch * 0.1 * wobble;
        const wide = strokeWidth * pitch * (0.9 + own() * 0.2);
        bands.push({ vertical, at, width: wide, color: vertical ? main : cross, seed: bandSeed });
        // Every other gap carries a thin stripe, so the check has a second rhythm.
        if ((i & 1) === 0) {
          bands.push({
            vertical,
            at: at + pitch / 2,
            width: Math.min(0.13, (1 - strokeWidth) * 0.4) * pitch,
            color: stripe,
            seed: bandSeed ^ 0x2545f491,
          });
        }
      }
      return bands;
    };

    ctx.save();
    // Wet paint over dry paint deepens the colour: darker on light paper, brighter on dark paper.
    ctx.globalAlpha = 0.85;
    for (const band of [...bandsAlong(true), ...bandsAlong(false)]) {
      ctx.globalCompositeOperation = paintBlend(band.color, bg);
      const half = (band.vertical ? height : width) / 2;
      const strokeLength = unit * 1.15;
      const first = Math.floor(-half / strokeLength) - 1;
      const last = Math.ceil(half / strokeLength) + 1;
      const back = (band.seed & 1) === 1;
      const phase = ((band.seed >>> 8) % 100) / 100;
      for (let k = first; k <= last; k++) {
        const cut = (index: number) => (index + phase + 0.36 * noise(index * 7.3, band.seed % 997)) * strokeLength;
        const lap = band.width * 0.3;
        const from = cut(k) - lap;
        const to = cut(k + 1) + lap;
        if (to < -half - band.width || from > half + band.width) continue;
        const steps = Math.max(8, Math.min(120, Math.ceil((to - from) / Math.max(band.width * 0.09, 2))));
        const drift = band.seed % 613;
        const spine = Array.from({ length: steps + 1 }, (_, i) => {
          const along = back ? to + (from - to) * (i / steps) : from + (to - from) * (i / steps);
          const across = band.at + noise(along / (unit * 0.45), drift + k * 0.35) * pitch * 0.16 * wobble;
          return band.vertical
            ? { x: width / 2 + across, y: height / 2 + along }
            : { x: width / 2 + along, y: height / 2 + across };
        });
        dryStroke(ctx, noise, spine, {
          width: band.width,
          color: band.color,
          dryness,
          strands: Math.round(Math.max(6, Math.min(44, band.width / 1.6))),
          offset: (band.seed % 199) + k * 17.3,
        });
      }
    }
    ctx.restore();
  },
};
