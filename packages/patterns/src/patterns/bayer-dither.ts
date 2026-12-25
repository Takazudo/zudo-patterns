import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, centeredGridOrigin, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

// Modulatable Params audit (pgen#2190, flow-a): all three sliders exposed as
// modulatable. Profiles fall out of the pgen#2187 heuristic:
//   - matrixOrder  → 'stepped'  (int step, no structural key)
//   - cellSize     → 'stepped'  (int step; A-type granularity-via-relabel, no
//     `granularity:true` flag, so it is NOT the 'granularity' profile. The key
//     `cells`/`cellSize` is deliberately excluded from STRUCTURAL_KEY_SUBSTRINGS.)
//   - gradientAngle → 'stepped' (int step 15)
const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'matrixOrder', label: 'Matrix Order', min: 1, max: 4, step: 1, defaultValue: 3 },
  { type: 'slider', key: 'cellSize', label: 'Cell Size (Granularity)', min: 2, max: 14, step: 1, defaultValue: 5 },
  { type: 'slider', key: 'gradientAngle', label: 'Gradient Angle', min: 0, max: 360, step: 15, defaultValue: 45 },
  {
    // rng-choice: low-tone color index into the shuffled fg pool.
    key: 'lowToneIndex',
    label: 'Low Tone Color',
    type: 'select',
    options: Array.from({ length: 7 }, (_, i) => ({ value: i, label: String(i) })),
    defaultValue: 0,
    advanced: true,
  },
  {
    // rng-choice: high-tone color offset from low tone (1..6 so tones never collide).
    key: 'highToneOffset',
    label: 'High Tone Offset',
    type: 'select',
    options: Array.from({ length: 6 }, (_, i) => ({ value: i + 1, label: String(i + 1) })),
    defaultValue: 1,
    advanced: true,
  },
  {
    // rng-scalar: gradient gamma curve (0.8..1.4). Controls tonal balance.
    key: 'gamma',
    label: 'Gamma',
    type: 'slider',
    min: 0.8,
    max: 1.4,
    step: 0.05,
    defaultValue: 0.8,
    advanced: true,
  },
];

/**
 * Build a 2^order × 2^order ordered Bayer threshold matrix via the
 * Kronecker recursion. Values are normalized to [0,1).
 */
function buildBayer(order: number): { matrix: number[][]; size: number } {
  let m: number[][] = [[0]];
  for (let o = 0; o < order; o++) {
    const n = m.length;
    const next: number[][] = Array.from({ length: n * 2 }, () => new Array<number>(n * 2).fill(0));
    for (let y = 0; y < n; y++) {
      for (let x = 0; x < n; x++) {
        const v = m[y][x];
        next[y][x] = 4 * v + 0;
        next[y][x + n] = 4 * v + 2;
        next[y + n][x] = 4 * v + 3;
        next[y + n][x + n] = 4 * v + 1;
      }
    }
    m = next;
  }
  const size = m.length;
  const denom = size * size;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      m[y][x] = m[y][x] / denom;
    }
  }
  return { matrix: m, size };
}

/**
 * Bayer dither — a smooth directional gradient field is thresholded against a
 * recursively-built ordered Bayer matrix, producing the classic stippled
 * digital dither look. Distinct from `halftone` (variable-radius dot screen):
 * here every cell is a uniform square painted with one of two palette colors
 * decided by a per-cell ordered threshold.
 */
// scheme-mode: semantic — bg + two fg pool colors picked by the ordered threshold
export const bayerDither: PatternGenerator = {
  name: 'bayer-dither',
  displayName: 'Bayer Dither',
  description: 'A two-tone gradient rendered in retro pixel-art dither — tidy checker-like dot stipples that thin out toward the light end and pack densely toward the dark, like an old game console screen.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand, colorScheme } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { bg, fgColors } = setupPatternRender(ctx, options);

    const order = Math.round(getParam(options, paramDefs, 'matrixOrder'));
    const { matrix, size } = buildBayer(order);

    // cellSize is the granularity control (pgen#2114): smaller cells = finer dither.
    const cellSize = Math.max(1, getParam(options, paramDefs, 'cellSize'));
    const angleDeg = getParam(options, paramDefs, 'gradientAngle');
    const ang = (angleDeg * Math.PI) / 180;
    const dirX = Math.cos(ang);
    const dirY = Math.sin(ang);

    // Two DISTINCT tones from the shuffled fg pool — seed-randomized via params.
    // loIdx and hiOffset are both rng-choice params. For schemes with fewer than 7 fg colors,
    // clamp hiOffset to (len-1) to keep the palette-size-relative guarantee that hi ≠ lo.
    const loIdx = Math.round(getParam(options, paramDefs, 'lowToneIndex')) % fgColors.length;
    const rawHiOffset = Math.round(getParam(options, paramDefs, 'highToneOffset'));
    // Clamp so hiOffset stays in [1, len-1] when palette is smaller than 7.
    const hiOffset = fgColors.length > 1 ? ((rawHiOffset - 1) % (fgColors.length - 1)) + 1 : 0;
    const hiIdx = (loIdx + hiOffset) % fgColors.length;
    const lo = fgColors[loIdx];
    const hi = fgColors[hiIdx];
    // Gradient gamma — rng-scalar param (0.8..1.4), controls tonal balance.
    const gamma = getParam(options, paramDefs, 'gamma');

    const cols = Math.ceil(width / cellSize) + 2;
    const rows = Math.ceil(height / cellSize) + 2;
    const { ox, oy } = centeredGridOrigin(width, height, cellSize);

    // Projection range for normalizing the gradient to [0,1].
    const proj = (cx: number, cy: number) => (cx / width) * dirX + (cy / height) * dirY;
    const minP = Math.min(0, proj(width, 0), proj(0, height), proj(width, height), proj(0, 0));
    const maxP = Math.max(0, proj(width, 0), proj(0, height), proj(width, height), proj(0, 0));
    const span = maxP - minP || 1;

    for (let row = -1; row < rows - 1; row++) {
      for (let col = -1; col < cols - 1; col++) {
        const px = col * cellSize + ox;
        const py = row * cellSize + oy;
        let t = (proj(px + cellSize / 2, py + cellSize / 2) - minP) / span;
        t = Math.min(1, Math.max(0, t));
        t = Math.pow(t, gamma);

        const threshold = matrix[wrapIndex(row, size)][wrapIndex(col, size)];
        ctx.fillStyle = t > threshold ? hi : lo;
        ctx.fillRect(px, py, cellSize + 1, cellSize + 1);
      }
    }
  },
};
