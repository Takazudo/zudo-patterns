import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { withAlpha } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

// --- Types ---

type MotifType = 'petal' | 'tomoe' | 'diamond' | 'star' | 'wave';
type FrameType = 'maru' | 'futo-maru' | 'double' | 'snow-ring' | 'none';

interface CellMotif {
  foldCount: number;
  motifType: MotifType;
  frameType: FrameType;
  colorIndex: number;
}

// --- Weighted random helpers ---

const FOLD_WEIGHTS: [number, number][] = [
  [3, 3],
  [5, 3],
  [6, 3],
  [7, 1],
  [8, 2],
];

const MOTIF_TYPES: MotifType[] = ['petal', 'tomoe', 'diamond', 'star', 'wave'];
const FRAME_TYPES: FrameType[] = ['maru', 'futo-maru', 'double', 'snow-ring', 'none'];

function weightedChoice(rand: () => number, weights: [number, number][]): number {
  const total = weights.reduce((s, w) => s + w[1], 0);
  let r = rand() * total;
  for (const [value, weight] of weights) {
    r -= weight;
    if (r <= 0) return value;
  }
  return weights[weights.length - 1][0];
}

// --- Motif drawing functions (arc-only, no beziers) ---

function drawPetal(
  ctx: CanvasRenderingContext2D,
  radius: number,
  foldCount: number,
  sw: number,
  filled: boolean,
): void {
  const angleStep = (Math.PI * 2) / foldCount;
  // Vesica piscis petals: two overlapping arcs per petal
  const petalLength = radius * 0.75;
  const arcRadius = petalLength * 0.9;

  for (let i = 0; i < foldCount; i++) {
    const angle = angleStep * i;
    ctx.save();
    ctx.rotate(angle);

    // Two arcs forming a lens/petal shape
    const offset = petalLength * 0.35;
    ctx.beginPath();
    // Left arc
    ctx.arc(-offset, 0, arcRadius, -Math.PI * 0.3, Math.PI * 0.3);
    // Right arc (closing the lens)
    ctx.arc(offset, 0, arcRadius, Math.PI - Math.PI * 0.3, Math.PI + Math.PI * 0.3);
    ctx.closePath();

    if (filled) {
      ctx.fill();
    } else {
      ctx.lineWidth = sw;
      ctx.stroke();
    }
    ctx.restore();
  }
}

function drawTomoe(
  ctx: CanvasRenderingContext2D,
  radius: number,
  foldCount: number,
  sw: number,
  filled: boolean,
): void {
  const angleStep = (Math.PI * 2) / foldCount;
  const headR = radius * 0.2;
  const tailR = radius * 0.45;

  for (let i = 0; i < foldCount; i++) {
    const angle = angleStep * i;
    ctx.save();
    ctx.rotate(angle);

    // Comma/magatama shape via arcs
    ctx.beginPath();
    // Head circle (outer arc)
    ctx.arc(0, -tailR + headR, headR, 0, Math.PI * 2);
    if (filled) {
      ctx.fill();
    } else {
      ctx.lineWidth = sw;
      ctx.stroke();
    }

    // Tail curve: outer arc then inner arc
    ctx.beginPath();
    ctx.arc(0, 0, tailR, -Math.PI * 0.5, Math.PI * 0.15);
    ctx.arc(0, 0, tailR * 0.4, Math.PI * 0.15, -Math.PI * 0.5, true);
    ctx.closePath();
    if (filled) {
      ctx.fill();
    } else {
      ctx.lineWidth = sw;
      ctx.stroke();
    }

    ctx.restore();
  }
}

function drawDiamond(
  ctx: CanvasRenderingContext2D,
  radius: number,
  foldCount: number,
  sw: number,
  filled: boolean,
): void {
  const angleStep = (Math.PI * 2) / foldCount;
  const dw = radius * 0.15;
  const dh = radius * 0.4;
  const dist = radius * 0.45;

  for (let i = 0; i < foldCount; i++) {
    const angle = angleStep * i;
    ctx.save();
    ctx.rotate(angle);

    // Diamond as 4-point polygon at radial position
    ctx.beginPath();
    ctx.moveTo(dist, -dh);
    ctx.lineTo(dist + dw, 0);
    ctx.lineTo(dist, dh);
    ctx.lineTo(dist - dw, 0);
    ctx.closePath();
    if (filled) {
      ctx.fill();
    } else {
      ctx.lineWidth = sw;
      ctx.stroke();
    }

    ctx.restore();
  }
}

function drawStar(
  ctx: CanvasRenderingContext2D,
  radius: number,
  foldCount: number,
  sw: number,
  filled: boolean,
): void {
  const angleStep = (Math.PI * 2) / foldCount;
  const outerR = radius * 0.7;
  const innerR = radius * 0.3;

  // Pointed star from intersecting lines
  ctx.beginPath();
  for (let i = 0; i < foldCount; i++) {
    const outerAngle = angleStep * i - Math.PI / 2;
    const innerAngle = outerAngle + angleStep / 2;
    const ox = Math.cos(outerAngle) * outerR;
    const oy = Math.sin(outerAngle) * outerR;
    const ix = Math.cos(innerAngle) * innerR;
    const iy = Math.sin(innerAngle) * innerR;
    if (i === 0) {
      ctx.moveTo(ox, oy);
    } else {
      ctx.lineTo(ox, oy);
    }
    ctx.lineTo(ix, iy);
  }
  ctx.closePath();
  if (filled) {
    ctx.fill();
  } else {
    ctx.lineWidth = sw;
    ctx.stroke();
  }

  // Central intersecting lines for extra detail (outline mode only)
  if (!filled) {
    ctx.lineWidth = sw * 0.6;
    for (let i = 0; i < foldCount; i++) {
      const angle = angleStep * i;
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.lineTo(Math.cos(angle) * outerR, Math.sin(angle) * outerR);
      ctx.stroke();
    }
  }
}

function drawWave(
  ctx: CanvasRenderingContext2D,
  radius: number,
  foldCount: number,
  sw: number,
  filled: boolean,
): void {
  const angleStep = (Math.PI * 2) / foldCount;
  // Seigaiha-inspired concentric arc segments
  const layers = 3;

  for (let i = 0; i < foldCount; i++) {
    const angle = angleStep * i;
    ctx.save();
    ctx.rotate(angle);

    for (let l = 1; l <= layers; l++) {
      const r = (radius * 0.25 * l) / layers + radius * 0.15;
      const sweep = angleStep * 0.4;
      ctx.beginPath();
      ctx.arc(0, 0, r, -sweep, sweep);
      if (filled && l === layers) {
        ctx.lineTo(0, 0);
        ctx.closePath();
        ctx.fill();
      } else {
        ctx.lineWidth = sw;
        ctx.stroke();
      }
    }

    ctx.restore();
  }
}

// --- Frame drawing ---

function drawFrame(
  ctx: CanvasRenderingContext2D,
  frameType: FrameType,
  radius: number,
  sw: number,
): void {
  if (frameType === 'none') return;

  switch (frameType) {
    case 'maru':
      ctx.beginPath();
      ctx.arc(0, 0, radius, 0, Math.PI * 2);
      ctx.lineWidth = sw;
      ctx.stroke();
      break;

    case 'futo-maru':
      ctx.beginPath();
      ctx.arc(0, 0, radius, 0, Math.PI * 2);
      ctx.lineWidth = sw * 2.5;
      ctx.stroke();
      break;

    case 'double':
      ctx.beginPath();
      ctx.arc(0, 0, radius, 0, Math.PI * 2);
      ctx.lineWidth = sw;
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(0, 0, radius * 0.88, 0, Math.PI * 2);
      ctx.lineWidth = sw * 0.6;
      ctx.stroke();
      break;

    case 'snow-ring': {
      // Scalloped edge — a ring of overlapping arcs
      const scallops = 16;
      const scR = radius * 0.12;
      ctx.lineWidth = sw;
      for (let i = 0; i < scallops; i++) {
        const a = (Math.PI * 2 * i) / scallops;
        const cx = Math.cos(a) * radius;
        const cy = Math.sin(a) * radius;
        ctx.beginPath();
        ctx.arc(cx, cy, scR, 0, Math.PI * 2);
        ctx.stroke();
      }
      break;
    }
  }
}

// --- Main motif renderer ---

function drawMotif(
  ctx: CanvasRenderingContext2D,
  motif: CellMotif,
  radius: number,
  sw: number,
  fillMode: number,
  fgColor: string,
  bgColor: string,
): void {
  const filled = fillMode === 0; // solid
  const isCounterchange = fillMode === 2;

  ctx.save();

  // Clip to circle
  ctx.beginPath();
  ctx.arc(0, 0, radius, 0, Math.PI * 2);
  ctx.clip();

  if (isCounterchange) {
    // Fill the clipping circle with fg color, then overlay motif shapes in bg color
    // (figure-ground reversal without destination-out, which would punch through
    // underlying layers like the background fill and lattice)
    ctx.fillStyle = fgColor;
    ctx.fillRect(-radius, -radius, radius * 2, radius * 2);
    ctx.fillStyle = bgColor;
    ctx.strokeStyle = bgColor;
  } else {
    ctx.fillStyle = fgColor;
    ctx.strokeStyle = fgColor;
  }

  // Draw the selected motif type
  switch (motif.motifType) {
    case 'petal':
      drawPetal(ctx, radius, motif.foldCount, sw, filled || isCounterchange);
      break;
    case 'tomoe':
      drawTomoe(ctx, radius, motif.foldCount, sw, filled || isCounterchange);
      break;
    case 'diamond':
      drawDiamond(ctx, radius, motif.foldCount, sw, filled || isCounterchange);
      break;
    case 'star':
      drawStar(ctx, radius, motif.foldCount, sw, filled || isCounterchange);
      break;
    case 'wave':
      drawWave(ctx, radius, motif.foldCount, sw, filled || isCounterchange);
      break;
  }

  ctx.restore();

  // Draw frame on top
  ctx.strokeStyle = fgColor;
  drawFrame(ctx, motif.frameType, radius, sw);
}

// --- Lattice ---

function drawLattice(
  ctx: CanvasRenderingContext2D,
  cols: number,
  rows: number,
  cellSize: number,
  startX: number,
  startY: number,
  color: string,
  sw: number,
): void {
  ctx.strokeStyle = withAlpha(color, 0.35);
  ctx.lineWidth = sw * 0.5;
  ctx.lineCap = 'round';

  for (let row = -1; row < rows; row++) {
    for (let col = -1; col < cols; col++) {
      const cx = startX + col * cellSize + cellSize / 2;
      const cy = startY + row * cellSize + cellSize / 2;
      const half = cellSize / 2;

      // Cross connecting to neighbors
      // Horizontal
      ctx.beginPath();
      ctx.moveTo(cx + half * 0.4, cy);
      ctx.lineTo(cx + half * 1.6, cy);
      ctx.stroke();

      // Vertical
      ctx.beginPath();
      ctx.moveTo(cx, cy + half * 0.4);
      ctx.lineTo(cx, cy + half * 1.6);
      ctx.stroke();

      // Small diamond at midpoints
      const dm = half * 0.12;
      const midX = cx + half;
      const midY = cy + half;
      ctx.beginPath();
      ctx.moveTo(midX, midY - dm);
      ctx.lineTo(midX + dm, midY);
      ctx.lineTo(midX, midY + dm);
      ctx.lineTo(midX - dm, midY);
      ctx.closePath();
      ctx.stroke();
    }
  }
}

// --- Param definitions ---

const paramDefs: ParamDef[] = [
  {
    // Pattern Granularity Refactor (pgen#2093 A-type): the seed-randomized backing
    // slider IS the granularity control (cellSize = max(w,h)/gridDivisions). No
    // separate granularity:true slider — matches islamic-star / voxel-iso-blocks
    // (identical cellSize math). Byte-identical to the former B-type default
    // because the dropped /granularity divided by 1.
    key: 'gridDivisions',
    label: 'Grid Divisions (Granularity)',
    type: 'slider',
    min: 3,
    max: 12,
    step: 1,
    defaultValue: 6,
  },
  {
    key: 'motifComplexity',
    label: 'Motif Complexity',
    type: 'slider',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 2,
  },
  {
    key: 'strokeWidth',
    label: 'Stroke Width',
    type: 'slider',
    min: 0.03,
    max: 0.20,
    step: 0.01,
    defaultValue: 0.10,
  },
  {
    key: 'latticeEnabled',
    label: 'Lattice',
    type: 'toggle',
    defaultValue: 1,
  },
  {
    key: 'motifVariety',
    label: 'Motif Variety',
    type: 'slider',
    min: 0,
    max: 1,
    step: 0.05,
    defaultValue: 0.5,
  },
  {
    key: 'fillMode',
    label: 'Fill Mode',
    type: 'select',
    options: [
      { value: 0, label: 'Solid' },
      { value: 1, label: 'Outline' },
      { value: 2, label: 'Counterchange' },
    ],
    defaultValue: 0,
  },
  {
    // Base motif type when motifVariety is low. Originally drawn once via
    // MOTIF_TYPES[floor(rand()*5)] (kamon-tile.ts:511). Exposed as a seed-
    // randomized select so the user can fix or randomize the base shape.
    // 0=random (preserves old behavior), 1-5 = specific motif types.
    key: 'baseMotifType',
    label: 'Base Motif',
    type: 'select',
    options: [
      { value: -1, label: 'Random' },
      { value: 0, label: 'Petal' },
      { value: 1, label: 'Tomoe' },
      { value: 2, label: 'Diamond' },
      { value: 3, label: 'Star' },
      { value: 4, label: 'Wave' },
    ],
    defaultValue: -1,
    advanced: true,
  },
  {
    // Base frame type when motifVariety is low. Originally drawn once via
    // FRAME_TYPES[floor(rand()*4)] excluding 'none' (kamon-tile.ts:512).
    // -1 = random, 0-3 = specific frame types (none excluded as base).
    key: 'baseFrameType',
    label: 'Base Frame',
    type: 'select',
    options: [
      { value: -1, label: 'Random' },
      { value: 0, label: 'Maru' },
      { value: 1, label: 'Futo-maru' },
      { value: 2, label: 'Double' },
      { value: 3, label: 'Snow Ring' },
    ],
    defaultValue: -1,
    advanced: true,
  },
  {
    // Base fold count when motifVariety is low. Originally drawn once via
    // weightedChoice over {3,5,6,7,8} (kamon-tile.ts:513).
    // 0 = random (uses weighted choice), fixed values override it.
    key: 'baseFoldCount',
    label: 'Base Fold Count',
    type: 'select',
    options: [
      { value: 0, label: 'Random' },
      { value: 3, label: '3' },
      { value: 5, label: '5' },
      { value: 6, label: '6' },
      { value: 7, label: '7' },
      { value: 8, label: '8' },
    ],
    defaultValue: 0,
    advanced: true,
  },
  {
    // Motif radius as a fraction of cell size. Hardcoded at 0.42 (kamon-tile.ts:507).
    key: 'motifRadiusRatio',
    label: 'Motif Radius',
    type: 'slider',
    min: 0.2,
    max: 0.6,
    step: 0.01,
    defaultValue: 0.42,
    advanced: true,
  },
];

/**
 * Kamon Tile pattern — grid of procedurally-generated circular motifs
 * inspired by Japanese kamon (family crest) designs. Uses non-standard fold
 * counts and abstract geometric primitives to create "fake kamon" that stay
 * purely decorative. All curves are circle-arc based.
 */
// scheme-mode: semantic — bg + heraldic crest colors from fg pool
export const kamonTile: PatternGenerator = {
  name: 'kamon-tile',
  displayName: 'Kamon Tile',
  description: 'Grid of procedural circle-arc motifs inspired by Japanese kamon crests',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand, colorScheme } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { bg, fgColors } = setupPatternRender(ctx, options);

    // Parameters
    const gridDivisions = getParam(options, paramDefs, 'gridDivisions');
    const motifComplexity = Math.round(getParam(options, paramDefs, 'motifComplexity'));
    const strokeWidthFactor = getParam(options, paramDefs, 'strokeWidth');
    const latticeEnabled = getParam(options, paramDefs, 'latticeEnabled');
    const motifVariety = getParam(options, paramDefs, 'motifVariety');
    const fillMode = getParam(options, paramDefs, 'fillMode');

    const motifRadiusRatio = getParam(options, paramDefs, 'motifRadiusRatio');

    // Grid setup — gridDivisions is the A-type granularity control (pgen#2093).
    // Formerly cellSize = max/gridDivisions/granularity; the /granularity factor
    // is dropped (it divided by 1 at the old default, so this is byte-identical).
    const cellSize = Math.max(width, height) / gridDivisions;
    const cols = Math.ceil(width / cellSize) + 2;
    const rows = Math.ceil(height / cellSize) + 2;
    const startX = (width - cols * cellSize) / 2;
    const startY = (height - rows * cellSize) / 2;
    const cellRadius = cellSize * motifRadiusRatio;
    const sw = cellRadius * strokeWidthFactor;

    // Pre-select a "base" motif type (used when variety is low).
    // The three base-type params are seed-randomized selects; randomizeDefaults
    // already consumed their rand() draws, so we read the resolved values here.
    // A value of -1 means "use weighted/seeded choice" (random option).
    const baseMotifTypeIdx = Math.round(getParam(options, paramDefs, 'baseMotifType'));
    const baseMotifType: MotifType = baseMotifTypeIdx >= 0
      ? MOTIF_TYPES[baseMotifTypeIdx % MOTIF_TYPES.length]
      : MOTIF_TYPES[Math.floor(rand() * MOTIF_TYPES.length)];
    const baseFrameTypeIdx = Math.round(getParam(options, paramDefs, 'baseFrameType'));
    const baseFrameType: FrameType = baseFrameTypeIdx >= 0
      ? FRAME_TYPES[baseFrameTypeIdx % (FRAME_TYPES.length - 1)] // exclude 'none'
      : FRAME_TYPES[Math.floor(rand() * (FRAME_TYPES.length - 1))];
    const baseFoldCountParam = Math.round(getParam(options, paramDefs, 'baseFoldCount'));
    const baseFoldCount = baseFoldCountParam > 0
      ? baseFoldCountParam
      : weightedChoice(rand, FOLD_WEIGHTS);

    // Generate per-cell motifs
    // Always consume the same number of rand() calls per cell regardless of
    // the variety branch, so that adjusting motifVariety doesn't cause
    // butterfly-effect changes across the entire grid.
    const cellMotifs: CellMotif[] = [];
    for (let row = -1; row < rows; row++) {
      for (let col = -1; col < cols; col++) {
        const useVariety = rand() < motifVariety;

        const varFoldCount = weightedChoice(rand, FOLD_WEIGHTS);
        const varMotifType = MOTIF_TYPES[Math.floor(rand() * MOTIF_TYPES.length)];
        const varFrameType = FRAME_TYPES[Math.floor(rand() * FRAME_TYPES.length)];
        const colorIndex = Math.floor(rand() * fgColors.length);

        const foldCount = useVariety ? varFoldCount : baseFoldCount;
        const motifType = useVariety ? varMotifType : baseMotifType;
        const frameType = useVariety ? varFrameType : baseFrameType;

        cellMotifs.push({ foldCount, motifType, frameType, colorIndex });
      }
    }

    // Draw lattice first (behind motifs)
    if (latticeEnabled) {
      const latticeColor = fgColors.length > 1 ? fgColors[1] : fgColors[0];
      drawLattice(ctx, cols, rows, cellSize, startX, startY, latticeColor, sw);
    }

    // Draw motifs
    let idx = 0;
    for (let row = -1; row < rows; row++) {
      for (let col = -1; col < cols; col++) {
        const cx = startX + col * cellSize + cellSize / 2;
        const cy = startY + row * cellSize + cellSize / 2;
        const motif = cellMotifs[idx++];
        const fgColor = fgColors[motif.colorIndex];

        ctx.save();
        ctx.translate(cx, cy);

        // Draw complexity layers
        for (let layer = 0; layer < motifComplexity; layer++) {
          const layerScale = 1 - layer * 0.28;
          const layerRadius = cellRadius * layerScale;
          const layerSw = sw * layerScale;

          ctx.save();
          // Slight rotation offset per layer for visual interest
          if (layer > 0) {
            ctx.rotate((Math.PI / motif.foldCount) * layer * 0.5);
          }

          drawMotif(ctx, motif, layerRadius, layerSw, fillMode, fgColor, bg);
          ctx.restore();
        }

        ctx.restore();
      }
    }
  },
};
