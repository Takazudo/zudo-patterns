import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const DEG_STEP_CANDIDATES = [29, 31, 37, 39, 47, 71, 73, 97];

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'petals', label: 'Petal Param (n)', min: 2, max: 9, step: 1, defaultValue: 6 },
  { type: 'slider', key: 'lineWidth', label: 'Line Width', min: 0.4, max: 2, step: 0.1, defaultValue: 0.8 },
  // 'layers' is an element repeat-count but its key misses the structural
  // needle list (pgen#2187 excludes 'layer' to avoid matching layerRotation), so
  // the heuristic would mis-tag it 'stepped'. Pin it 'structural'.
  { type: 'slider', key: 'layers', label: 'Layers', min: 1, max: 3, step: 1, defaultValue: 1, modulationProfile: 'structural' },
  // Pattern Granularity Refactor (pgen#2109, B-geo M1): replaces the former global
  // options.zoom. Scale > 1 → the rose grows past the frame; < 1 → shrinks.
  // migrationFormula: identity (oldZoom → newValue); default 1 = zoom=1.
  // EXCLUDED from the modulatable expose-all: the granularity×modulatable parity
  // invariant (granularity-parity-confirm.test.ts) forbids both flags on one
  // slider. Per-pattern opt-in granularity modulation (pgen#2188) is a separate,
  // deliberate choice the engine sub (pgen#2191) would land — not part of this audit.
  granularityParam({ label: 'Scale' }),
  // Exposed hidden knobs (pgen#2459):
  // Degree step d — the chord-step in degrees that defines the lattice shape.
  // rng-choice: originally drawn per layer from DEG_STEP_CANDIDATES. seedRandomize:true.
  // defaultValue -1 means "use seed-randomized pick" (handled in generate).
  {
    type: 'select',
    key: 'degreeStep',
    label: 'Degree Step',
    options: [
      { value: -1, label: 'Randomize' },
      ...DEG_STEP_CANDIDATES.map((d) => ({ value: d, label: String(d) })),
    ],
    defaultValue: -1,
    advanced: true,
  },
  // Web stroke alpha — rng-scalar, drawn once per layer (default 1 layer = once).
  // seedRandomize:true. Default 0.55 = mid-range of 0.4..0.7 (maurer-rose.ts:61).
  { type: 'slider', key: 'webAlpha', label: 'Web Opacity', min: 0.4, max: 0.7, step: 0.02, defaultValue: 0.55, advanced: true },
];

const DEG = Math.PI / 180;

/**
 * Maurer rose: sample the rose r = sin(n·θ) at the discrete angles θ = d·i
 * degrees (i = 0..360) and connect successive samples with STRAIGHT chords.
 * The chords cross the interior to form the rose's signature lattice web —
 * distinct from the smooth `rose-curve`.
 */
// scheme-mode: semantic — bg + chord web (+ optional rose outline) from fg pool
export const maurerRose: PatternGenerator = {
  name: 'maurer-rose',
  displayName: 'Maurer Rose',
  description: 'Straight lines strung across a flower-like rose curve, weaving into a dense web of petals and starbursts',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const n = getParam(options, paramDefs, 'petals');
    const lineWidth = getParam(options, paramDefs, 'lineWidth');
    const layers = getParam(options, paramDefs, 'layers');
    const scale = getParam(options, paramDefs, 'granularity');
    const degreeStepParam = getParam(options, paramDefs, 'degreeStep');
    const webAlphaParam = getParam(options, paramDefs, 'webAlpha');

    const cx = width / 2;
    const cy = height / 2;
    // Granularity (pgen#2109) scales the rose. Default 1 = zoom=1.
    const radius = (Math.min(width, height) / 2) * 0.92 * scale;

    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';

    for (let layer = 0; layer < layers; layer++) {
      // d is the degree step that creates the chord web; coprime-ish to 360.
      // When degreeStep is -1 (Randomize), pick from candidates with rand(); otherwise use the param.
      const d = (degreeStepParam < 0)
        ? DEG_STEP_CANDIDATES[Math.floor(rand() * DEG_STEP_CANDIDATES.length)] + layer * 2
        : degreeStepParam + layer * 2;
      const webColor = fgColors[layer % fgColors.length];
      const outlineColor = fgColors[(layer + 1) % fgColors.length];
      // webAlpha param (seedRandomize) replaces the per-layer rand draw (pgen#2459).
      const webAlpha = webAlphaParam;

      // Straight-chord web: connect θ = d·i degrees for i = 0..360.
      ctx.strokeStyle = withAlpha(webColor, webAlpha);
      ctx.lineWidth = Math.max(0.4, lineWidth * Math.sqrt(scale));
      ctx.beginPath();
      for (let i = 0; i <= 360; i++) {
        const theta = d * i * DEG;
        const r = radius * Math.sin(n * theta);
        const x = cx + r * Math.cos(theta);
        const y = cy + r * Math.sin(theta);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();

      // Faint smooth rose outline behind the web for contrast.
      ctx.strokeStyle = withAlpha(outlineColor, webAlpha * 0.6);
      ctx.lineWidth = Math.max(0.4, lineWidth * 1.4 * Math.sqrt(scale));
      ctx.beginPath();
      for (let i = 0; i <= 720; i++) {
        const theta = i * 0.5 * DEG;
        const r = radius * Math.sin(n * theta);
        const x = cx + r * Math.cos(theta);
        const y = cy + r * Math.sin(theta);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();
    }
  },
};
