import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, shuffleArray, lerpColor } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // gridDivisions: integer step + 'divisions' needle → heuristic 'structural'.
  { type: 'slider', key: 'gridDivisions', label: 'Grid Divisions', min: 2, max: 12, step: 1, defaultValue: 6 },
  // 'sides' (polygon vertex count) and 'rings' (per-cell repeat count) are
  // element counts whose keys miss the structural needle list (pgen#2187); the
  // heuristic would mis-tag them 'stepped'. Pin both 'structural'.
  { type: 'slider', key: 'sides', label: 'Polygon Sides', min: 3, max: 8, step: 1, defaultValue: 4, modulationProfile: 'structural' },
  { type: 'slider', key: 'rings', label: 'Rings Per Cell', min: 3, max: 14, step: 1, defaultValue: 8, modulationProfile: 'structural' },
  { type: 'slider', key: 'rotationStep', label: 'Rotation Step', min: 0, max: 24, step: 1, defaultValue: 10 },
  { type: 'slider', key: 'shrink', label: 'Shrink Factor', min: 0.7, max: 0.94, step: 0.01, defaultValue: 0.85 },
  { type: 'slider', key: 'lineWidth', label: 'Line Width', min: 0.5, max: 3, step: 0.1, defaultValue: 1.2 },
  // Pattern Granularity Refactor (pgen#2108): per-pattern granularity (former global
  // "zoom"). granularity:true → skipped before rand() (zero PRNG draws, never
  // seed-randomized); default 1 reproduces the pre-refactor zoom=1 render.
  // EXCLUDED from the modulatable expose-all: the granularity×modulatable parity
  // invariant forbids both flags on one slider. Per-pattern opt-in granularity
  // modulation (pgen#2188) is a separate, deliberate choice — not part of this audit.
  granularityParam(),
  // Exposed hidden constant (pgen#2459, hardcoded-const → seedRandomize:false so default preserves current look):
  // Outermost polygon radius as fraction of cell — controls gap between neighbouring cells.
  // Default 0.45 preserves current look (nested-polygons.ts:74).
  { type: 'slider', key: 'cellRadius', label: 'Cell Fill Ratio', min: 0.25, max: 0.6, step: 0.01, defaultValue: 0.45, advanced: true },
];

/**
 * Nested polygons. Each grid cell holds N concentric polygons, each scaled
 * down and rotated by a fixed increment from the previous, creating a
 * spiral-tunnel op-art illusion. Ring colours interpolate between two palette
 * colours from inside to out.
 */
// scheme-mode: semantic — bg + two fg-pool colors interpolated across the nested rings
export const nestedPolygons: PatternGenerator = {
  name: 'nested-polygons',
  displayName: 'Nested Polygons',
  description: 'Concentric rotating, shrinking polygons forming spiral-tunnel op-art',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const gridDivisions = getParam(options, paramDefs, 'gridDivisions');
    const sides = getParam(options, paramDefs, 'sides');
    const rings = getParam(options, paramDefs, 'rings');
    const rotationStep = (getParam(options, paramDefs, 'rotationStep') * Math.PI) / 180;
    const shrink = getParam(options, paramDefs, 'shrink');
    const lineWidthBase = getParam(options, paramDefs, 'lineWidth');
    const granularity = getParam(options, paramDefs, 'granularity');
    const cellRadius = getParam(options, paramDefs, 'cellRadius');

    const baseCell = Math.max(width, height) / gridDivisions;
    const cell = baseCell / granularity;

    const shuffled = shuffleArray(fgColors, rand);
    const cols = Math.ceil(width / cell) + 1;
    const rows = Math.ceil(height / cell) + 1;

    for (let row = 0; row < rows; row++) {
      for (let col = 0; col < cols; col++) {
        const cx = col * cell + cell / 2;
        const cy = row * cell + cell / 2;

        const innerColor = shuffled[Math.floor(rand() * shuffled.length)];
        const outerColor = shuffled[Math.floor(rand() * shuffled.length)];
        const baseRotation = rand() * Math.PI * 2;
        // Per-cell rotation direction adds the tunnel-twist variety.
        const dir = rand() < 0.5 ? 1 : -1;

        drawNestedPolygons(
          ctx,
          cx,
          cy,
          cell * cellRadius,
          sides,
          rings,
          baseRotation,
          rotationStep * dir,
          shrink,
          innerColor,
          outerColor,
          Math.max(0.4, lineWidthBase / granularity),
        );
      }
    }
  },
};

function drawNestedPolygons(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  radius: number,
  sides: number,
  rings: number,
  baseRotation: number,
  rotationStep: number,
  shrink: number,
  innerColor: string,
  outerColor: string,
  lineWidth: number,
): void {
  ctx.lineWidth = lineWidth;
  ctx.lineJoin = 'round';

  let r = radius;
  let rot = baseRotation;
  for (let ring = 0; ring < rings && r > 0.5; ring++) {
    const t = rings > 1 ? ring / (rings - 1) : 0;
    ctx.strokeStyle = lerpColor(outerColor, innerColor, t);
    ctx.beginPath();
    for (let s = 0; s <= sides; s++) {
      const a = rot + (s / sides) * Math.PI * 2;
      const px = cx + Math.cos(a) * r;
      const py = cy + Math.sin(a) * r;
      if (s === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.closePath();
    ctx.stroke();

    r *= shrink;
    rot += rotationStep;
  }
}
