import type {
  ParamDef,
  ParamModulation,
  PatternGenerator,
  PatternOptions,
} from '@takazudo/zudo-patterns-sdk';
import { getParam, createRandom, hashString } from '@takazudo/zudo-patterns-sdk';
import { hexToRgb } from '@takazudo/zudo-patterns-sdk';
import { getStaticParamKeys, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternColors, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const PATTERN_NAME = 'moire';

/**
 * Maximum number of layers the GPU shader supports.
 */
const GPU_MAX_LAYERS = 3;

/**
 * Pre-computed per-layer base-seeded geometry for the GPU path.
 *
 * Computed once at module load from the OLD pattern name `'moire-drift'`
 * (kept for backward compat so any saved GPU-rendered compositions that used
 * the old fixed geometry continue to render identically).
 *
 * See moire-drift.ts GPU_LAYER_GEOMETRY for original derivation.
 */
const GPU_LAYER_GEOMETRY = (() => {
  const rand = createRandom(hashString('moire-drift')); // keep old key for compat
  const baseAngle = rand() * Math.PI;
  const angleDeltas: number[] = [];
  const spacingMults: number[] = [];
  const alphas: number[] = [];
  const driftSigns: number[] = [];
  for (let layer = 0; layer < GPU_MAX_LAYERS; layer++) {
    const angleDeltaSign = rand() < 0.5 ? 1 : -1;
    const angleDeltaMag = 0.02 + rand() * 0.06;
    const spacingVarSign = rand() < 0.5 ? 1 : -1;
    const alphaJitter = rand();
    angleDeltas.push(layer === 0 ? 0 : angleDeltaMag * angleDeltaSign);
    spacingMults.push(1 + layer * 0.05 * spacingVarSign);
    alphas.push(0.3 + alphaJitter * 0.2);
    driftSigns.push(layer === 0 ? 0 : (layer % 2 === 1 ? 1 : -1));
  }
  return { baseAngle, angleDeltas, spacingMults, alphas, driftSigns };
})();

/**
 * Param Modulation unification (pgen#2055 batch 2).
 *
 * `paramDefs` carries the original three static params (layerCount select,
 * lineSpacing slider, lineWidth slider) PLUS two new `modulatable` motion-
 * coordinate sliders, `layerRotation` and `layerTranslation`.
 *
 *  - `layerRotation`: rotation drift in radians added to non-base layer angles.
 *    Neutral = 0. Range [-12.57, 12.57] = [-4π, 4π] holds ±2 full turns.
 *
 *  - `layerTranslation`: perpendicular translation as a multiple of lineSpacing.
 *    Neutral = 0. Range [-4, 4] holds ±4 full spacing periods.
 */
const paramDefs: ParamDef[] = [
  { type: 'select', key: 'layerCount', label: 'Layer Count', options: [{ value: 2, label: '2 layers' }, { value: 3, label: '3 layers' }], defaultValue: 2 },
  { type: 'slider', key: 'lineSpacing', label: 'Line Spacing', min: 2, max: 30, step: 1, defaultValue: 9 },
  { type: 'slider', key: 'lineWidth', label: 'Line Width', min: 0.5, max: 5, step: 0.25, defaultValue: 1.75 },
  { type: 'slider', key: 'layerRotation', label: 'Layer Rotation', min: -12.57, max: 12.57, step: 0.01, defaultValue: 0 },
  { type: 'slider', key: 'layerTranslation', label: 'Layer Translation', min: -4, max: 4, step: 0.01, defaultValue: 0 },
  // Exposed hidden constant (pgen#2459):
  // Angle delta scale — multiplier on per-layer angle perturbation magnitude.
  // Default 1.0 preserves current look; higher values spread layers further apart.
  // GPU-wired: multiplies the precomputed u_angleDeltas in the shader (moire.frag).
  { type: 'slider', key: 'angleDeltaScale', label: 'Angle Variance', min: 0, max: 4, step: 0.1, defaultValue: 1.0, advanced: true },
  // Pattern Granularity Refactor (pgen#2097, B-lin). Replaces the former global
  // `options.zoom` granularity knob (touched both lineSpacing /zoom and lineWidth
  // /zoom, so a dedicated slider rather than relabel). Seed-randomizes like any
  // slider (pgen#3474) — draws one value; the M1 `granularity` flag now marks only the
  // zoom-knob identity (render-path oversample compensation). NOT modulatable:
  // EXCLUDED from the modulatable expose-all because the granularity×modulatable
  // parity invariant forbids both flags on one slider. Per-pattern opt-in
  // granularity modulation (pgen#2188) is a separate, deliberate choice — not this audit.
  granularityParam(),
];

/**
 * Default modulation preset reproducing the legacy `moire-drift` motion (pgen#2055).
 *
 * The old drift applied a sawtooth linear ramp to each non-base layer:
 *   rotationDrift   = rotationCycles · 2π · τ  (radians; legacy default: 1 cycle)
 *   translationDrift = translationCycles · τ    (spacing units; legacy default: 1 cycle)
 *
 * These are sawtooth LFO waveforms at rate = legacy cycle count. The sawtooth
 * center=0 depth=D sweeps ±D; since driftSign alternates (+1/-1) per layer, the
 * signed contribution is ±D. For rotation, depth=π (half-turn) gives a ±π swing
 * per layer, producing a full 2π relative rotation between +1 and -1 layers —
 * visually equivalent to the old 2π linear ramp (moiré is π-periodic in rotation).
 * For translation, depth=1 gives ±1 spacing-unit swing.
 */
const ROT_DEPTH = Math.PI; // ≈ 3.14159 — matches legacy rotationCycles=1 default
const TRANS_DEPTH = 1.0;   // one spacing period — matches legacy translationCycles=1 default

const defaultModulations: Record<string, ParamModulation> = {
  layerRotation: {
    paramKey: 'layerRotation',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [ROT_DEPTH],
  },
  layerTranslation: {
    paramKey: 'layerTranslation',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [TRANS_DEPTH],
  },
};

/**
 * Moiré interference pattern from overlaid line grids at slight angle offsets.
 *
 * Unified from the former static `moire` + animated `moire-drift` (pgen#2055 batch 2).
 * At `layerRotation=0` and `layerTranslation=0` the pattern is the original static
 * moiré, byte-identical to the pre-epic render. Motion comes from the modulatable
 * rotation and translation params driven by `defaultModulations`.
 */
// scheme-mode: cyclic — interference line colors from fg pool
export const moire: PatternGenerator = {
  name: PATTERN_NAME,
  schemeMode: 'cyclic',
  displayName: 'Moiré',
  description: 'Interference patterns from overlapping line grids at slight angle offsets',
  paramDefs,
  defaultModulations,
  // Legacy routing hint so chooseRenderPath still routes the unified pattern
  // to GPU during the transition (spec §9 AnimatableMeta note). Motion comes
  // from the default modulation preset, not from this metadata.
  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },
  perfScore: {
    reference: { isolated_p75_ms: 0.3, composite_4_p75_ms: 0.4 },
    tier: 'low',
  },

  /**
   * GPU acceleration module. When the dispatcher reports
   * `webgl2 + highp + !forceCpu`, the runtime renders this fragment shader
   * instead of running `generate()`. The CPU `generate()` stays intact as the
   * deterministic fallback / export-of-record path.
   *
   * The motion uniforms (`u_layerRotation`, `u_layerTranslation`) are the
   * already-modulated per-frame values: the host runs `resolveModulatedParams`
   * before calling `buildUniforms`, so `getParam` here reads the resolved value
   * for the current frame. The shader contains NO time math.
   */
  gpu: {
    loadFragSource: () => import('./moire.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      // We deliberately do NOT call `randomizeDefaults` here — the dispatcher
      // supplies `rand: () => 0`. See moire.frag for documented deltas.
      const granularity = getParam(options, paramDefs, 'granularity');
      const layerCount = getParam(options, paramDefs, 'layerCount');
      const baseSpacing = getParam(options, paramDefs, 'lineSpacing') / granularity;
      const lineWidth = Math.max(0.5, getParam(options, paramDefs, 'lineWidth') / granularity);
      // Already-modulated motion params (resolveModulatedParams ran host-side).
      const layerRotation = getParam(options, paramDefs, 'layerRotation');
      const layerTranslation = getParam(options, paramDefs, 'layerTranslation');

      const angleDeltaScale = getParam(options, paramDefs, 'angleDeltaScale');

      return {
        u_layerCount: layerCount,
        u_baseAngle: GPU_LAYER_GEOMETRY.baseAngle,
        u_baseSpacing: baseSpacing,
        u_lineHalfWidth: lineWidth * 0.5,
        u_layerRotation: layerRotation,
        u_layerTranslation: layerTranslation,
        // Scale angle deltas by the param; default 1.0 = original pre-baked values.
        u_angleDeltas: GPU_LAYER_GEOMETRY.angleDeltas.map((d) => d * angleDeltaScale),
        u_spacingMults: GPU_LAYER_GEOMETRY.spacingMults,
        u_alphas: GPU_LAYER_GEOMETRY.alphas,
        u_driftSigns: GPU_LAYER_GEOMETRY.driftSigns,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    // Seed-randomize every static (non-motion-offset) key — same rule the
    // viewer's getEffectiveParams/displayParams use, so every surface agrees.
    // `layerRotation`/`layerTranslation` are excluded automatically (symmetric
    // motion-offset sliders, default 0).
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternColors(options);
    // The bg fill is inlined rather than taken from `setupPatternRender` so the
    // shuffle sits in the prologue shape the GPU lane replays
    // (`cyclic-gpu-palette.ts`). `setupPatternRender` is exactly this pair
    // (`_setup.ts`), so the PRNG position and the painted bg are unchanged.
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, width, height);
    // Fixed 7 foreground slots, padded — moire.frag colors layer `l` with
    // `paletteRGB(l % FG_COUNT + 1)` where `FG_COUNT = 7`, against a hard-capped
    // 8-slot uniform, so the CPU must cycle over the same 7 padded slots rather
    // than over the scheme's true (possibly shorter) length.
    const fg = fgColors.slice(0, 7).map((hex) => hexToRgb(hex) as [number, number, number]);
    while (fg.length < 7) fg.push(fg[fg.length % Math.max(1, fg.length)] ?? [128, 128, 128]);

    const granularity = getParam(options, paramDefs, 'granularity');
    const numLayers = getParam(options, paramDefs, 'layerCount');
    const baseSpacing = getParam(options, paramDefs, 'lineSpacing') / granularity;
    const lineWidth = Math.max(0.5, getParam(options, paramDefs, 'lineWidth') / granularity);
    const angleDeltaScale = getParam(options, paramDefs, 'angleDeltaScale');
    const baseAngle = rand() * Math.PI;

    // Motion params: read straight from params (default 0). When a modulation
    // is active the host pre-pass has already resolved these to the per-frame
    // value; with both at 0 this is identical to the old static moire.
    const layerRotation = getParam(options, paramDefs, 'layerRotation');
    const layerTranslation = getParam(options, paramDefs, 'layerTranslation');

    const diagonal = Math.sqrt(width * width + height * height);
    const cx = width / 2;
    const cy = height / 2;

    ctx.lineWidth = lineWidth;

    for (let layer = 0; layer < numLayers; layer++) {
      // IMPORTANT: replicate the EXACT rand() call structure of the old static `moire.ts`
      // for byte-stable output (Convention 1). The old static moire used a ternary that
      // short-circuits for layer===0, consuming only 2 rand() calls there (spacing + alpha),
      // while layer>0 consumed 4. We must mirror this exactly.
      //
      // Old static moire code (lines 46-48):
      //   angleDelta = (layer === 0) ? 0 : (0.02 + rand() * 0.06) * (rand() < 0.5 ? 1 : -1)
      //   spacing = baseSpacing * (1 + layer * 0.05 * (rand() < 0.5 ? 1 : -1))
      //   alpha = 0.3 + rand() * 0.2
      const angleDelta = (layer === 0) ? 0 : (0.02 + rand() * 0.06) * angleDeltaScale * (rand() < 0.5 ? 1 : -1);
      // driftSign: 0 for base layer, alternating +1/-1 for upper layers.
      const driftSign = layer === 0 ? 0 : (layer % 2 === 1 ? 1 : -1);

      const angle = baseAngle + angleDelta * layer + driftSign * layerRotation;
      const spacingVarSign = rand() < 0.5 ? 1 : -1;
      const spacing = baseSpacing * (1 + layer * 0.05 * spacingVarSign);

      const [cr, cg, cb] = fg[layer % fg.length];
      const alpha = 0.3 + rand() * 0.2;
      ctx.strokeStyle = `rgba(${cr},${cg},${cb},${alpha})`;

      const cosA = Math.cos(angle);
      const sinA = Math.sin(angle);

      const layerTranslate = driftSign * layerTranslation * spacing;

      const numLines = Math.ceil(diagonal / spacing) + 2;

      for (let i = -Math.floor(numLines / 2); i <= Math.floor(numLines / 2); i++) {
        const offsetMag = i * spacing + layerTranslate;
        const offsetX = offsetMag * cosA;
        const offsetY = offsetMag * sinA;

        const x1 = cx + offsetX - diagonal * sinA;
        const y1 = cy + offsetY + diagonal * cosA;
        const x2 = cx + offsetX + diagonal * sinA;
        const y2 = cy + offsetY - diagonal * cosA;

        ctx.beginPath();
        ctx.moveTo(x1, y1);
        ctx.lineTo(x2, y2);
        ctx.stroke();
      }
    }
  },
};
