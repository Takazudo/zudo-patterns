import type {
  ParamDef,
  ParamModulation,
  PatternGenerator,
  PatternOptions,
} from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { createNoise2D, fbm } from '@takazudo/zudo-patterns-sdk';
import { hexToRgb } from '@takazudo/zudo-patterns-sdk';
import { getStaticParamKeys, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { hashString } from '@takazudo/zudo-patterns-sdk';
import { setupPatternColors } from '@takazudo/zudo-patterns-sdk/setup';
// GPU module. The .frag source is loaded lazily via `loadFragSource` (a
// per-pattern dynamic import) so it stays out of the eager bundle (pgen#3485).

const PATTERN_NAME = 'marble';

/**
 * Deterministic vein-direction angle for the GPU path.
 *
 * Computed once at module load from the pattern name, NOT from the user's
 * seed slug (the dispatcher passes `rand: () => 0` to buildUniforms).
 * Stable for every render, every seed — the documented delta from the CPU.
 * See marble.frag DELTA #1.
 */
const GPU_VEIN_ANGLE = (hashString(PATTERN_NAME) / 0x1_0000_0000) * Math.PI;
const GPU_VEIN_DIR_X = Math.cos(GPU_VEIN_ANGLE);
const GPU_VEIN_DIR_Y = Math.sin(GPU_VEIN_ANGLE);

/**
 * Param Modulation unification (pgen#2054, batch 1).
 *
 * `paramDefs` carries the original three STATIC sliders PLUS two new
 * `modulatable` motion-coordinate sliders, `turbOffsetX` / `turbOffsetY`.
 * These offsets are fed into both turbulence layer sample coords — exactly
 * where the old `marble-drift` injected its `circularTimeOffset`. With both
 * at 0 the pattern is the original static marble.
 *
 * Range note: the legacy `timeRadius` default was 0.8, so the drift swept
 * the offset over ±0.8 around 0. A [-3, 3] range (step 0.1, default 0)
 * comfortably holds that swing with headroom.
 */
// Modulation audit (pgen#2185/pgen#2190): all sliders modulatable (expose-all).
// Profiles via heuristic — all float steps → smooth (noiseScale is the A-type
// granularity LABEL but has no `granularity` flag, so NOT the 'granularity'
// profile). turbOffsetX/Y are the existing motion carriers.
const paramDefs: ParamDef[] = [
  // Pattern Granularity Refactor (pgen#2097, A-type): this existing seed-randomized
  // slider IS the granularity control now. Label updated; NO `granularity` flag
  // (it must stay seed-randomized for byte-identity). The former `* zoom` factor
  // is dropped here AND on veinFrequency below — at the old zoom=1 default this
  // is a pure no-op (note † in pattern-granularity-refactor.md §3.1).
  { key: 'noiseScale', label: 'Noise Scale (Granularity)', type: 'slider', min: 0.002, max: 0.015, step: 0.001, defaultValue: 0.005 },
  { key: 'veinFrequency', label: 'Vein Frequency', type: 'slider', min: 0.005, max: 0.1, step: 0.005, defaultValue: 0.02 },
  { key: 'turbulenceAmplitude', label: 'Turbulence Amplitude', type: 'slider', min: 1, max: 20, step: 0.5, defaultValue: 5 },
  { key: 'turbOffsetX', label: 'Turb Offset X', type: 'slider', min: -3, max: 3, step: 0.1, defaultValue: 0 },
  { key: 'turbOffsetY', label: 'Turb Offset Y', type: 'slider', min: -3, max: 3, step: 0.1, defaultValue: 0 },
  // Exposed hidden constants (pgen#2459):
  // Vein contrast gamma: pow(normalized, gamma) — default 0.6 preserves current look (marble.ts:205)
  { key: 'veinGamma', label: 'Vein Contrast', type: 'slider', min: 0.3, max: 2, step: 0.05, defaultValue: 0.6, advanced: true },
  // Second turbulence layer weight as fraction of turbulenceAmp — default 0.5 (marble.ts:202)
  { key: 'turb2Weight', label: 'Turb2 Weight', type: 'slider', min: 0, max: 1, step: 0.05, defaultValue: 0.5, advanced: true },
];

/**
 * Default modulation preset reproducing the legacy `marble-drift` motion
 * (pgen#2054, spec §9 row 2). The old drift injected
 * `(cos 2πτ, sin 2πτ) · timeRadius` (timeRadius default 0.8) into turbulence.
 *
 * PHASE-PAIR (locked, matches Wave 4 template):
 *   - turbOffsetX = cos(2πτ)·0.8  →  sine LFO, phase 0.25 (sin(2π(τ+0.25)) === cos(2πτ))
 *   - turbOffsetY = sin(2πτ)·0.8  →  sine LFO, phase 0   (sin(2π(τ+0)) === sin(2πτ))
 */
const DRIFT_DEPTH = 0.8; // legacy timeRadius default
const defaultModulations: Record<string, ParamModulation> = {
  turbOffsetX: {
    paramKey: 'turbOffsetX',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sine', rate: 1, phase: 0.25 }],
    depths: [DRIFT_DEPTH],
  },
  turbOffsetY: {
    paramKey: 'turbOffsetY',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sine', rate: 1, phase: 0 }],
    depths: [DRIFT_DEPTH],
  },
};

/**
 * Marble pattern — Marble veining using turbulent noise.
 *
 * Unified from the former static `marble` + animated `marble-drift`
 * (pgen#2054, batch 1). The static look is unchanged; the drift motion now
 * lives in two modulatable offset sliders driven by `defaultModulations`.
 */
// scheme-mode: cyclic — marbled vein colors from fg pool
export const marble: PatternGenerator = {
  name: PATTERN_NAME,
  schemeMode: 'cyclic',
  // The noise field is created BEFORE setupPatternColors — see the
  // GPU-parity note at the createNoise2D call in generate() below.
  cyclicReplay: 'noise2d',
  displayName: 'Marble',
  description: 'Swirling marble stone with rippling, branching veins running through a polished mineral surface',
  paramDefs,
  defaultModulations,
  // Kept as a legacy hint so chooseRenderPath still routes the unified pattern
  // to GPU during the transition (spec §9 AnimatableMeta note).
  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },
  // perf score inherited from the former marble-drift twin (C2 audit).
  perfScore: {
    reference: { isolated_p75_ms: 0.3, composite_4_p75_ms: 0.5 },
    tier: 'low',
  },

  /**
   * GPU acceleration module. When the dispatcher reports
   * `webgl2 + highp + !forceCpu`, the runtime renders this fragment shader.
   *
   * The offset uniforms (`u_turbOffsetX` / `u_turbOffsetY`) are the
   * already-modulated per-frame values. The shader contains NO time math.
   */
  gpu: {
    loadFragSource: () => import('./marble.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      // We deliberately do NOT call `randomizeDefaults` here — the dispatcher
      // supplies `rand: () => 0`. See DELTA #4 in marble.frag.
      const noiseScale = getParam(options, paramDefs, 'noiseScale');
      const veinFrequency = getParam(options, paramDefs, 'veinFrequency');
      const turbAmp = getParam(options, paramDefs, 'turbulenceAmplitude');
      // Already-modulated offsets (resolveModulatedParams ran host-side).
      const turbOffsetX = getParam(options, paramDefs, 'turbOffsetX');
      const turbOffsetY = getParam(options, paramDefs, 'turbOffsetY');

      const veinGamma = getParam(options, paramDefs, 'veinGamma');
      const turb2Weight = getParam(options, paramDefs, 'turb2Weight');

      return {
        u_noiseScale: noiseScale,
        u_baseNoiseScale: 0.005, // noiseScale slider defaultValue — center anchor
        u_veinFrequency: veinFrequency,
        u_turbAmp: turbAmp,
        u_turbOffsetX: turbOffsetX,
        u_turbOffsetY: turbOffsetY,
        // Vein direction is base-seeded from the pattern name (see the
        // GPU_VEIN_ANGLE comment above). Stable for every render, every seed.
        u_veinDir: [GPU_VEIN_DIR_X, GPU_VEIN_DIR_Y],
        u_veinGamma: veinGamma,
        u_turb2Weight: turb2Weight,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand, colorScheme } = options;
    // Seed-randomize every static (non-motion-offset) key — same rule the
    // viewer's getEffectiveParams/displayParams use, so every surface agrees.
    // `turbOffsetX`/`turbOffsetY` are excluded automatically (symmetric
    // motion-offset sliders, default 0).
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    // noise is created from base-seeded rand — structural, never animated.
    // GPU-parity note (pgen#4408): createNoise2D consumes exactly 255 PRNG draws
    // (its 256-entry Fisher-Yates table), so the shuffle inside
    // setupPatternColors below does NOT sit at the standard cyclic PRNG
    // position that `resolveGpuPaletteSlots` replays. Do not hoist the colour
    // call above this line "to conform" — that reseeds the entire noise field
    // for every seed. The GPU replay burns the noise table instead.
    const noise = createNoise2D(rand);

    const { bg, fgColors } = setupPatternColors(options);

    const noiseScale = getParam(options, paramDefs, 'noiseScale');
    // Granularity Root Point: anchor the noiseScale zoom about the canvas center.
    // baseNoiseScale is the slider's neutral reference (its defaultValue); the
    // recenter term is (noiseScale − baseNoiseScale)-shaped, vanishing when
    // noiseScale equals its default. Mirrors the GPU idiom in marble.frag.
    const BASE_NOISE_SCALE = 0.005; // noiseScale slider defaultValue
    const gcx = width / 2;
    const gcy = height / 2;
    const frequency = getParam(options, paramDefs, 'veinFrequency');
    const turbulenceAmp = getParam(options, paramDefs, 'turbulenceAmplitude');
    // Offset coords injected into turbulence sampling. Read straight from params
    // (default 0). When a modulation is active the host pre-pass has already
    // resolved these to the per-frame value; with no modulation they are 0.
    const offsetX = getParam(options, paramDefs, 'turbOffsetX');
    const offsetY = getParam(options, paramDefs, 'turbOffsetY');
    const veinGamma = getParam(options, paramDefs, 'veinGamma');
    const turb2Weight = getParam(options, paramDefs, 'turb2Weight');

    // Random vein direction angle — base-seeded, stable across animation.
    const angle = rand() * Math.PI;
    const dirX = Math.cos(angle);
    const dirY = Math.sin(angle);

    // Pre-parse colors. The slice/pad-to-7 pair is the canonical GPU-parity
    // recipe (pgen#4365): marble.frag hard-codes FG_COUNT 7, so a short user
    // palette (validateScheme allows 2..7 colors) must still resolve to exactly
    // 7 foreground entries or the two lanes pick a different vein colour index.
    // `resolveGpuPaletteSlots` mirrors this rule.
    const parsedBg = hexToRgb(bg);
    const fg = fgColors.slice(0, 7).map((hex) => hexToRgb(hex) as [number, number, number]);
    while (fg.length < 7) fg.push(fg[fg.length % Math.max(1, fg.length)] ?? [128, 128, 128]);

    const imageData = ctx.createImageData(width, height);
    const data = imageData.data;

    // Adaptive step: larger canvases use bigger steps for performance
    const step = Math.max(1, Math.round(Math.min(width, height) / 1200));

    for (let y = 0; y < height; y += step) {
      for (let x = 0; x < width; x += step) {
        // Center-anchored noise coord (Granularity Root Point). At
        // noiseScale == baseNoiseScale this reduces to x * noiseScale exactly.
        const nx = (x - gcx) * noiseScale + gcx * BASE_NOISE_SCALE;
        const ny = (y - gcy) * noiseScale + gcy * BASE_NOISE_SCALE;

        // Two turbulence layers, each sampled with the offset so the marble
        // veining flows when modulation is active.
        const turb1 = fbm(noise, nx + offsetX, ny + offsetY, 6, 2, 0.5);
        const turb2 = fbm(noise, nx + 3.7 + offsetX, ny + 7.1 + offsetY, 4, 2, 0.5);

        // Project position along vein direction (static — direction is base-seeded)
        const projected = (x * dirX + y * dirY) * frequency;

        // Classic marble formula with combined turbulence
        const veinValue = Math.sin(projected + turb1 * turbulenceAmp + turb2 * turbulenceAmp * turb2Weight);

        const normalized = (veinValue + 1) / 2;
        const veinIntensity = Math.pow(normalized, veinGamma);

        // Choose vein color based on turbulence
        const colorIdx = Math.abs(Math.floor(turb2 * fg.length)) % fg.length;
        const [vr, vg, vb] = fg[colorIdx];

        // Blend between background and vein color
        const r = Math.round(parsedBg[0] + (vr - parsedBg[0]) * veinIntensity);
        const g = Math.round(parsedBg[1] + (vg - parsedBg[1]) * veinIntensity);
        const b = Math.round(parsedBg[2] + (vb - parsedBg[2]) * veinIntensity);

        for (let dy = 0; dy < step && y + dy < height; dy++) {
          for (let dx = 0; dx < step && x + dx < width; dx++) {
            const idx = ((y + dy) * width + (x + dx)) * 4;
            data[idx] = r;
            data[idx + 1] = g;
            data[idx + 2] = b;
            data[idx + 3] = 255;
          }
        }
      }
    }

    ctx.putImageData(imageData, 0, 0);
  },
};
