import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, colorOffsetParam, wrapIndex, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // Granularity (B-type): scales ribbon thickness + the vertical pitch between ribbons.
  granularityParam(),
  // [rng-choice] Palette rotation offset for the ribbon fills.
  colorOffsetParam(),
  {
    // [hardcoded-const] Ribbon thickness as a fraction of the row pitch (was 0.55).
    // Leaves a visible bg gap between passes — distinct from a full-fill band stack.
    key: 'thicknessRatio',
    label: 'Ribbon Width',
    type: 'slider',
    min: 0.2,
    max: 0.85,
    step: 0.05,
    defaultValue: 0.55,
  },
  {
    // [hardcoded-const] Wave amplitude as a multiple of the row pitch (was 0.8).
    // High amplitude makes ribbons swing far and cross into neighbouring rows.
    key: 'amplitudeRatio',
    label: 'Sway',
    type: 'slider',
    min: 0.2,
    max: 2,
    step: 0.05,
    defaultValue: 0.8,
  },
  {
    // [hardcoded-const] Wavelength as a multiple of row pitch (was 3.5). Long
    // wavelength = lazy sweeping meander; short = a tight serpentine.
    key: 'wavelengthRatio',
    label: 'Wavelength',
    type: 'slider',
    min: 1.5,
    max: 8,
    step: 0.1,
    defaultValue: 3.5,
    advanced: true,
  },
];

const BASE_PITCH = 54;

/**
 * Undulating Ribbon — thick filled serpentine bands that snake horizontally with
 * a per-row phase shift, leaving a clear background gap between passes. Each
 * ribbon is a constant-thickness sinuous band (top + bottom share one sine), so
 * it reads as a heavy flowing ribbon — NOT a thin sine stroke and NOT a gapless
 * parallel-band fill.
 */
// scheme-mode: semantic — bg from palette[0]; ribbon fills cycle the fg pool
export const undulatingRibbon: PatternGenerator = {
  name: 'undulating-ribbon',
  displayName: 'Undulating Ribbon',
  description: 'Thick serpentine bands weaving across the canvas with background gaps between each pass',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const pitch = Math.max(14, BASE_PITCH * granularity);
    const thicknessRatio = getParam(options, paramDefs, 'thicknessRatio');
    const amplitudeRatio = getParam(options, paramDefs, 'amplitudeRatio');
    const wavelengthRatio = getParam(options, paramDefs, 'wavelengthRatio');
    const colorOffset = Math.round(getParam(options, paramDefs, 'colorOffset'));

    const thickness = Math.max(4, pitch * thicknessRatio);
    const amplitude = pitch * amplitudeRatio;
    const wavelength = Math.max(8, pitch * wavelengthRatio);
    const stepX = Math.max(2, wavelength / 28);

    // Per-row phase jitter — consume rand() unconditionally for PRNG stability.
    const rowCount = Math.ceil((height + amplitude * 2) / pitch) + 4;
    const rowPhase: number[] = [];
    for (let i = 0; i < rowCount; i++) {
      // Stagger each ribbon by a fraction of a cycle plus a touch of seed jitter.
      rowPhase.push(i * Math.PI * 0.65 + (rand() * 2 - 1) * 0.4);
    }

    // Anchor row pitch about the canvas center — see pattern-spec §"Granularity Root Point".
    const { oy } = centeredGridOrigin(width, height, pitch);

    const centerline = (x: number, baseY: number, phase: number): number =>
      baseY + Math.sin((x / wavelength) * 2 * Math.PI + phase) * amplitude;

    for (let row = -2; row < rowCount; row++) {
      const baseY = row * pitch + oy;
      const phase = rowPhase[wrapIndex(row, rowPhase.length)];
      const color = fgColors[wrapIndex(row + colorOffset, fgColors.length)];
      ctx.fillStyle = color;
      ctx.beginPath();
      // Top edge of the ribbon left -> right.
      ctx.moveTo(-stepX, centerline(-stepX, baseY, phase) - thickness / 2);
      for (let x = -stepX; x <= width + stepX; x += stepX) {
        ctx.lineTo(x, centerline(x, baseY, phase) - thickness / 2);
      }
      // Bottom edge right -> left, parallel to the top (constant thickness).
      for (let x = width + stepX; x >= -stepX; x -= stepX) {
        ctx.lineTo(x, centerline(x, baseY, phase) + thickness / 2);
      }
      ctx.closePath();
      ctx.fill();
    }
  },
};
