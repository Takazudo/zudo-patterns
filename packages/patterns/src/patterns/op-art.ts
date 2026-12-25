import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, COLOR_OFFSET_OPTIONS } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'select', key: 'shapeType', label: 'Shape Type', options: [{ value: 0, label: 'Circles' }, { value: 1, label: 'Squares' }], defaultValue: 0 },
  // Pattern Granularity Refactor (pgen#2095): A-type — relabelled existing backing slider.
  // Formerly divided by options.zoom; zoom is now folded into this value at rest (zoom=1 identity).
  // A-type granularity (no granularity:true flag); non-integer step (0.5) → heuristic 'smooth'.
  { type: 'slider', key: 'baseSpacing', label: 'Base Spacing (Granularity)', min: 1, max: 15, step: 0.5, defaultValue: 6 },
  { type: 'slider', key: 'bumpStrength', label: 'Bump Strength', min: 0.1, max: 1.5, step: 0.05, defaultValue: 0.55 },
  // Exposed hidden knobs (pgen#2459):
  // Number of distortion bump points (rng-choice 1..2). seedRandomize:true.
  { type: 'select', key: 'bumpCount', label: 'Bump Count', options: [{ value: 1, label: '1' }, { value: 2, label: '2' }], defaultValue: 1, advanced: true },
  // First stripe color index into shuffled fg pool (rng-choice). seedRandomize:true.
  { type: 'select', key: 'color1Index', label: 'Color 1', options: COLOR_OFFSET_OPTIONS, defaultValue: 0, advanced: true },
  // Second stripe color index into shuffled fg pool (rng-choice). seedRandomize:true.
  { type: 'select', key: 'color2Index', label: 'Color 2', options: COLOR_OFFSET_OPTIONS, defaultValue: 0, advanced: true },
  // Spacing ripple frequency inside bump influence — hardcoded 0.05 (op-art.ts:69).
  { type: 'slider', key: 'rippleFreq', label: 'Ripple Frequency', min: 0.01, max: 0.1, step: 0.005, defaultValue: 0.05, advanced: true },
  // Stroke duty ratio — line width = spacing * ratio (hardcoded 0.45, op-art.ts:79).
  { type: 'slider', key: 'dutyCycle', label: 'Stripe Duty Cycle', min: 0.1, max: 0.9, step: 0.05, defaultValue: 0.45, advanced: true },
];

/**
 * Riley-style op art — concentric shapes with modulated spacing.
 * Spacing varies sinusoidally to create the illusion of a 3D surface
 * with convex bumps or concave dips.
 */
// scheme-mode: semantic — bg + op-art stripe colors from fg pool
export const opArt: PatternGenerator = {
  name: 'op-art',
  displayName: 'Op Art',
  description: 'Riley-style concentric shapes with sinusoidal spacing — 3D surface illusion',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { bg, fgColors } = setupPatternRender(ctx, options);

    // Choose shape type: circles or squares
    const shapeTypeValue = getParam(options, paramDefs, 'shapeType');
    const useCircles = shapeTypeValue === 0;

    // Center of the distortion — bumpCount param (seedRandomize replaces rand draw, pgen#2459).
    const numBumps = Math.round(getParam(options, paramDefs, 'bumpCount'));
    const rippleFreq = getParam(options, paramDefs, 'rippleFreq');
    const dutyCycle = getParam(options, paramDefs, 'dutyCycle');
    const bumps: { x: number; y: number; strength: number }[] = [];
    for (let i = 0; i < numBumps; i++) {
      bumps.push({
        x: width * (0.2 + rand() * 0.6),
        y: height * (0.2 + rand() * 0.6),
        strength: getParam(options, paramDefs, 'bumpStrength'),
      });
    }

    const maxDim = Math.max(width, height);
    const baseSpacing = getParam(options, paramDefs, 'baseSpacing');
    const numRings = Math.ceil(maxDim / baseSpacing) + 10;

    // Center of the concentric shapes
    const cx = width / 2;
    const cy = height / 2;

    // Pick two alternating colors using seed-randomized index params (pgen#2459).
    const color1Idx = Math.round(getParam(options, paramDefs, 'color1Index')) % fgColors.length;
    const color2Idx = Math.round(getParam(options, paramDefs, 'color2Index')) % fgColors.length;
    const color1 = fgColors[color1Idx];
    const color2 = fgColors[color2Idx];

    let currentRadius = 0;

    for (let i = 0; i < numRings; i++) {
      // Modulate spacing based on proximity to bump points
      let spacingMod = 1;
      for (const bump of bumps) {
        const dist = Math.abs(currentRadius - Math.sqrt(
          (cx - bump.x) ** 2 + (cy - bump.y) ** 2,
        ));
        const influence = Math.exp(-(dist * dist) / (maxDim * maxDim * 0.02));
        spacingMod += bump.strength * Math.sin(dist * rippleFreq) * influence;
      }

      const spacing = baseSpacing * Math.max(0.3, Math.min(2.5, spacingMod));
      currentRadius += spacing;

      if (currentRadius > maxDim) break;

      // Alternate colors
      ctx.strokeStyle = (i % 2 === 0) ? color1 : color2;
      ctx.lineWidth = spacing * dutyCycle;

      if (useCircles) {
        ctx.beginPath();
        ctx.arc(cx, cy, currentRadius, 0, Math.PI * 2);
        ctx.stroke();
      } else {
        // Concentric squares
        ctx.strokeRect(
          cx - currentRadius,
          cy - currentRadius,
          currentRadius * 2,
          currentRadius * 2,
        );
      }
    }
  },
};
