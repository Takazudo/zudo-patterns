import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

// Modulation audit (pgen#2185/pgen#2190): all sliders modulatable (expose-all).
// Profiles via heuristic — wedgeCount → structural ("count" needle + int step),
// spiralTwist/lengthJitter → smooth, granularity → granularity.
const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'wedgeCount', label: 'Wedge Count', min: 6, max: 48, step: 2, defaultValue: 24 },
  { type: 'slider', key: 'spiralTwist', label: 'Spiral Twist', min: 0, max: 1.5, step: 0.05, defaultValue: 0.2 },
  { type: 'slider', key: 'lengthJitter', label: 'Length Jitter', min: 0, max: 0.6, step: 0.05, defaultValue: 0.15 },
  // Granularity control (pgen#2114, B-lin): the former global zoom, now per-pattern.
  // Smaller = larger rays/hub. Excluded from seed-randomization (granularity:true);
  // default 1 reproduces the pre-refactor zoom=1 render. Modulatable per pgen#2185
  // carve-out (profile 'granularity'): EXPENSIVE full-CPU regen per frame; use sparingly.
  granularityParam(),
  // [rng-scalar] Global start rotation of the wedge fan (0..2π) (pgen#2460).
  { type: 'slider', key: 'startRotation', label: 'Start Rotation', min: 0, max: 6.28, step: 0.05, defaultValue: 0 },
  // [rng-scalar] Burst center X offset as fraction of width (0.4..0.6) (pgen#2460).
  { type: 'slider', key: 'centerXOffset', label: 'Center X', min: 0.3, max: 0.7, step: 0.01, defaultValue: 0.5, advanced: true },
  // [rng-scalar] Burst center Y offset as fraction of height (0.4..0.6) (pgen#2460).
  { type: 'slider', key: 'centerYOffset', label: 'Center Y', min: 0.3, max: 0.7, step: 0.01, defaultValue: 0.5, advanced: true },
  // [hardcoded-const] Center hub radius as fraction of min dimension (0.04) (pgen#2460).
  { type: 'slider', key: 'hubRadius', label: 'Hub Radius', min: 0.01, max: 0.12, step: 0.005, defaultValue: 0.04, advanced: true },
];

/**
 * Radial burst — a sunburst of N angular wedges sweeping out from a center,
 * filled by cycling palette colors. Each wedge can carry a slight spiral
 * twist and per-wedge outer-radius jitter so the rays read as a starburst
 * rather than a flat pie.
 */
// scheme-mode: semantic — bg + alternating wedge fills cycled from the fg pool
export const radialBurst: PatternGenerator = {
  name: 'radial-burst',
  displayName: 'Radial Burst',
  description: 'Sunburst of angular wedges with optional spiral twist and length jitter',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand, colorScheme } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { bg, fgColors } = setupPatternRender(ctx, options);

    const wedgeCount = Math.max(2, Math.round(getParam(options, paramDefs, 'wedgeCount')));
    const twist = getParam(options, paramDefs, 'spiralTwist');
    const jitter = getParam(options, paramDefs, 'lengthJitter');
    const granularity = getParam(options, paramDefs, 'granularity');

    // Center offset (pgen#2460: exposed as seedRandomize sliders).
    const cx = width * getParam(options, paramDefs, 'centerXOffset');
    const cy = height * getParam(options, paramDefs, 'centerYOffset');
    // Radius must always cover the canvas corners (scaled up so jitter never
    // leaves an uncovered gap). Granularity shrinks the apparent ray length.
    const maxReach = Math.hypot(width, height) * 1.4;
    const baseRadius = maxReach / granularity;

    // Start rotation (pgen#2460: exposed as seedRandomize slider).
    const startAngle = getParam(options, paramDefs, 'startRotation');
    const step = (Math.PI * 2) / wedgeCount;

    // Pre-roll a per-wedge jitter factor so output is deterministic.
    const reach: number[] = [];
    for (let i = 0; i < wedgeCount; i++) {
      reach.push(baseRadius * (1 - jitter + rand() * jitter * 1.2));
    }

    for (let i = 0; i < wedgeCount; i++) {
      const a0 = startAngle + i * step + twist * (i / wedgeCount);
      const a1 = startAngle + (i + 1) * step + twist * ((i + 1) / wedgeCount);
      const r = reach[i];

      ctx.fillStyle = fgColors[i % fgColors.length];
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.lineTo(cx + Math.cos(a0) * r, cy + Math.sin(a0) * r);
      // Arc along the outer edge so adjacent wedges meet cleanly.
      ctx.arc(cx, cy, r, a0, a1);
      ctx.closePath();
      ctx.fill();
    }

    // Small center hub in a contrasting palette color (pgen#2460: hubRadius exposed as slider).
    const hubR = Math.max(2, (Math.min(width, height) * getParam(options, paramDefs, 'hubRadius')) / granularity);
    ctx.fillStyle = fgColors[(wedgeCount + 1) % fgColors.length];
    ctx.beginPath();
    ctx.arc(cx, cy, hubR, 0, Math.PI * 2);
    ctx.fill();
  },
};
