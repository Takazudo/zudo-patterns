import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, createNoise2D, fbm, hexToRgb } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'bandCount',
    label: 'Rainfall Bands',
    min: 3,
    max: 12,
    step: 1,
    defaultValue: 6,
  },
  {
    type: 'slider',
    key: 'turbulence',
    label: 'Front Turbulence',
    min: 0,
    max: 1,
    step: 0.02,
    defaultValue: 0.45,
  },
  {
    type: 'slider',
    key: 'isohyetWidth',
    label: 'Isohyet Line Width',
    min: 0.5,
    max: 3,
    step: 0.1,
    defaultValue: 1.2,
  },
  granularityParam(),
];

/**
 * Isohyet Precipitation Map — a meteorological rainfall map drawn as nested
 * isohyets (lines of equal precipitation). An fbm field is quantized into
 * graduated rainfall bands filled with a wet→dry tint ramp, and thin contour
 * lines are traced along every band boundary to read as isohyet isolines.
 *
 * Distinct from elevation/topographic contours: the fill ramp reads as a
 * precipitation gradient and the framing is weather-map rainfall, not relief.
 */
// scheme-mode: semantic — bg + all fgColors from palette
export const isohyetPrecipMap: PatternGenerator = {
  name: 'isohyet-precip-map',
  displayName: 'Isohyet Precipitation Map',
  description:
    'Meteorological rainfall map: nested isohyets (equal-precipitation lines) banding a turbulent fbm field into a wet-to-dry tint ramp with thin contour boundaries.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;

    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const bandCount = getParam(options, paramDefs, 'bandCount');
    const turbulence = getParam(options, paramDefs, 'turbulence');
    const isohyetWidth = getParam(options, paramDefs, 'isohyetWidth');
    const granularity = getParam(options, paramDefs, 'granularity');

    const noise = createNoise2D(rand);
    // Sample the field on a tile grid (centers), not per pixel — bound to area.
    const minDim = Math.min(width, height);
    const cell = Math.max(2, Math.round(minDim / 90));
    const cols = Math.ceil(width / cell) + 1;
    const rows = Math.ceil(height / cell) + 1;

    // Granularity scales the noise feature size: higher = coarser fronts.
    const baseScale = 2.4;
    const noiseScale = baseScale * granularity;

    // Random drift so each seed centers the wet core differently.
    const offX = rand() * 1000;
    const offY = rand() * 1000;
    const warp = turbulence * 0.6;

    // Precompute the quantized band index field.
    const field = new Int16Array(cols * rows);
    for (let gy = 0; gy < rows; gy++) {
      for (let gx = 0; gx < cols; gx++) {
        const px = gx * cell;
        const py = gy * cell;
        const u = (px / minDim) * noiseScale + offX;
        const v = (py / minDim) * noiseScale + offY;
        // Domain-warp the sample for ragged weather-front edges.
        const wx = u + warp * fbm(noise, u + 5.2, v + 1.3, 2);
        const wy = v + warp * fbm(noise, u - 3.7, v + 9.1, 2);
        const raw = fbm(noise, wx, wy, 5); // [-1, 1]-ish
        const t = Math.min(0.999, Math.max(0, (raw + 1) / 2));
        field[gy * cols + gx] = Math.floor(t * bandCount);
      }
    }

    // Wet→dry tint ramp: low band = wettest (uses a deep fg color), high band
    // = driest (toward background-ish light fg). Pre-parse band fill colors.
    const bandFills: string[] = [];
    for (let b = 0; b < bandCount; b++) {
      // Blend a saturated "wet" fg with a paler fg by band position.
      const [wr, wg, wb] = hexToRgb(fgColors[b % fgColors.length]);
      const [dr, dg, db] = hexToRgb(fgColors[(b + 1) % fgColors.length]);
      const mix = bandCount > 1 ? b / (bandCount - 1) : 0;
      // Lighten driest bands so the gradient reads wet (dark/sat) → dry (pale).
      const lift = mix * 90;
      const r = Math.round(wr * (1 - mix) + dr * mix + lift);
      const g = Math.round(wg * (1 - mix) + dg * mix + lift);
      const bl = Math.round(wb * (1 - mix) + db * mix + lift);
      bandFills.push(
        `rgb(${Math.min(255, r)}, ${Math.min(255, g)}, ${Math.min(255, bl)})`,
      );
    }

    // Fill band cells.
    for (let gy = 0; gy < rows; gy++) {
      for (let gx = 0; gx < cols; gx++) {
        const b = field[gy * cols + gx];
        ctx.fillStyle = bandFills[b % bandFills.length];
        ctx.fillRect(gx * cell, gy * cell, cell + 1, cell + 1);
      }
    }

    // Trace isohyet lines along band boundaries: stroke a cell edge wherever the
    // band index changes between neighbours. lineCap round for clean joints.
    const lineColor = fgColors[(bandCount + 1) % fgColors.length];
    const [lr, lg, lb] = hexToRgb(lineColor);
    ctx.strokeStyle = `rgb(${Math.round(lr * 0.4)}, ${Math.round(lg * 0.4)}, ${Math.round(lb * 0.4)})`;
    ctx.lineWidth = isohyetWidth;
    ctx.lineCap = 'round';
    ctx.beginPath();
    for (let gy = 0; gy < rows; gy++) {
      for (let gx = 0; gx < cols; gx++) {
        const b = field[gy * cols + gx];
        const x = gx * cell;
        const y = gy * cell;
        // Right neighbour → vertical boundary segment.
        if (gx + 1 < cols && field[gy * cols + gx + 1] !== b) {
          ctx.moveTo(x + cell, y);
          ctx.lineTo(x + cell, y + cell);
        }
        // Bottom neighbour → horizontal boundary segment.
        if (gy + 1 < rows && field[(gy + 1) * cols + gx] !== b) {
          ctx.moveTo(x, y + cell);
          ctx.lineTo(x + cell, y + cell);
        }
      }
    }
    ctx.stroke();
  },
};
