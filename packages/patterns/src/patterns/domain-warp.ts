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
import { setupPatternColors } from '@takazudo/zudo-patterns-sdk/setup';
// GPU module. The .frag source is loaded lazily via `loadFragSource` (a
// per-pattern dynamic import) so it stays out of the eager bundle (pgen#3485).
// The .frag file is the
// user-source half of the assembled shader; the runtime side (use-gpu-canvas
// hook) wraps it with the standard lib chunks via assembleShader() before
// compile.

const PATTERN_NAME = 'domain-warp';

/** GLSL fbm() loop bound — keep in sync with FBM_MAX_OCTAVES in lib/fbm.glsl. */
const GPU_FBM_MAX_OCTAVES = 16;

/**
 * Param Modulation unification template (pgen#2053).
 *
 * `paramDefs` carries the original three STATIC sliders PLUS two new
 * `modulatable` motion-coordinate sliders, `noiseOffsetX` / `noiseOffsetY`.
 * These offsets are fed into the FIRST warp's sample coords — exactly where the
 * old `domain-warp-drift` injected its `circularTimeOffset`. With both at 0 the
 * pattern is the original static domain-warp.
 *
 * Range note: the legacy `timeRadius` default was 2, so the drift swept the
 * first-warp offset over ±2 around 0. A [-6, 6] range (step 0.5, default 0)
 * comfortably holds that ±2 swing with headroom for a user who dials up the
 * depth, while keeping the slider's static range sensible in noise space.
 */
const paramDefs: ParamDef[] = [
  // Pattern Granularity Refactor (pgen#2096): A-type — the existing seed-randomized
  // `noiseScale` slider IS the per-pattern granularity control (former global
  // "zoom"). Relabelled only; range/default/step and randomization unchanged, no
  // `granularity` flag (it stays seed-randomized). The old `* zoom` on noiseScale
  // and `/ zoom` on warpStrength are dropped — they cancelled in the warp product
  // (see code comment below), so removing both is byte-identical at zoom=1.
  // pgen#2190 flow-a: A-type granularity-via-relabel (no `granularity:true` flag),
  // float step → heuristic 'smooth'; NOT the 'granularity' profile.
  { key: 'noiseScale', label: 'Noise Scale (Granularity)', type: 'slider', min: 0.001, max: 0.02, step: 0.001, defaultValue: 0.004 },
  // pgen#2190 flow-a: continuous warp magnitude with integer step 5 → heuristic
  // 'stepped'. Left at the heuristic per task rule 3 (apply heuristic, don't
  // agonize over "reads well animated"); flagged as a continuous-but-stepped
  // param that pgen#2191/pgen#2193 may choose to smooth.
  { key: 'warpStrength', label: 'Warp Strength', type: 'slider', min: 20, max: 200, step: 5, defaultValue: 80 },
  // pgen#2190 flow-a: fBm detail-octave count; int step → heuristic 'stepped'.
  { key: 'octaves', label: 'Octaves', type: 'slider', min: 2, max: 8, step: 1, defaultValue: 4 },
  { key: 'noiseOffsetX', label: 'Noise Offset X', type: 'slider', min: -6, max: 6, step: 0.5, defaultValue: 0 },
  { key: 'noiseOffsetY', label: 'Noise Offset Y', type: 'slider', min: -6, max: 6, step: 0.5, defaultValue: 0 },
];

/**
 * Default modulation preset reproducing the legacy `domain-warp-drift` motion
 * (pgen#2053, spec §9 row 1). The old drift injected
 * `(cos 2πτ, sin 2πτ) · timeRadius` (timeRadius default 2) into the first warp.
 *
 * That is a quadrature pair of LFO sines at rate 1, depth = timeRadius:
 *   - noiseOffsetX = cos(2πτ)·2  →  sine LFO with phase 0.25 (sin(2π(τ+0.25)) === cos(2πτ))
 *   - noiseOffsetY = sin(2πτ)·2  →  sine LFO with phase 0    (sin(2π(τ+0))   === sin(2πτ))
 *
 * PHASE-CHOICE NOTE (locked for parity): this is the INVERSE of the spec §9
 * disposition table's "X phase 0 / Y phase 0.25". The table mislabels which
 * axis pairs with which phase: `circularTimeOffset` uses COS for X and SIN for
 * Y, and an LFO `sine` source needs phase 0.25 to equal cos. The CPU-vs-CPU
 * parity test (b) verifies this exactly. Wave 5's other `circularTimeOffset`
 * twins (marble-drift, glass-drift, topographic-drift) need the same X=0.25 /
 * Y=0 correction.
 */
const DRIFT_DEPTH = 2; // legacy timeRadius default
const defaultModulations: Record<string, ParamModulation> = {
  noiseOffsetX: {
    paramKey: 'noiseOffsetX',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sine', rate: 1, phase: 0.25 }],
    depths: [DRIFT_DEPTH],
  },
  noiseOffsetY: {
    paramKey: 'noiseOffsetY',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sine', rate: 1, phase: 0 }],
    depths: [DRIFT_DEPTH],
  },
};

/**
 * Domain Warp pattern — Layered noise with domain warping.
 *
 * Feed the output of one noise call as input coordinates to another, creating
 * swirling, psychedelic organic shapes rendered as filled regions.
 *
 * Unified from the former static `domain-warp` + animated `domain-warp-drift`
 * (pgen#2053, THE TEMPLATE). The static look is unchanged; the drift motion now
 * lives in two modulatable offset sliders driven by `defaultModulations`.
 */
// scheme-mode: cyclic — warped noise field colors from fg pool
export const domainWarp: PatternGenerator = {
  name: PATTERN_NAME,
  schemeMode: 'cyclic',
  // The noise field is created BEFORE setupPatternColors — see the
  // GPU-parity note at the createNoise2D call in generate() below.
  cyclicReplay: 'noise2d',
  displayName: 'Domain Warp',
  description: 'Smoky, marbled bands of color twist and fold into swirling organic shapes, like dye stirred through liquid',
  paramDefs,
  defaultModulations,
  // Kept as a legacy hint so chooseRenderPath still routes the unified pattern
  // to GPU during the transition (spec §9 AnimatableMeta note). Motion comes
  // from the default modulation preset, not from this metadata.
  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },
  // perf score inherited from the former domain-warp-drift twin (C2 audit).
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
   * The offset uniforms (`u_noiseOffsetX` / `u_noiseOffsetY`) are the
   * already-modulated per-frame values: the host (`use-gpu-canvas`) runs
   * `resolveModulatedParams` before calling `buildUniforms`, so `getParam`
   * here reads the resolved offset for the current frame. The shader contains
   * NO time math.
   */
  gpu: {
    loadFragSource: () => import('./domain-warp.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      // We deliberately do NOT call `randomizeDefaults(options, ..., rand)`
      // here — the dispatcher (use-gpu-canvas) supplies `rand: () => 0`, which
      // would make randomizeDefaults pick the minimum of every slider range.
      // The CPU path calls randomizeDefaults to pick seed-randomized slider
      // values, so the GPU and CPU paths have a documented delta on slider
      // behaviour for the "untouched sliders" case. See domain-warp.frag DELTA #2.
      // Granularity Refactor (pgen#2096): the `noiseScale` slider is now the
      // granularity control directly; the former `* zoom` / `/ zoom` factors are
      // dropped. CPU does `warpStrength * (noiseScale)` per FBM call, so the
      // product is just `warpStrength * noiseScale`. Pre-compute so the shader is
      // one multiply.
      const noiseScale = getParam(options, paramDefs, 'noiseScale');
      const warpStrength = getParam(options, paramDefs, 'warpStrength');
      const warpScale = warpStrength * noiseScale;
      const octaves = Math.max(
        1,
        Math.min(
          GPU_FBM_MAX_OCTAVES,
          Math.floor(getParam(options, paramDefs, 'octaves')),
        ),
      );
      // Already-modulated offsets (resolveModulatedParams ran host-side). Read
      // straight via getParam; default 0 when absent (static).
      const noiseOffsetX = getParam(options, paramDefs, 'noiseOffsetX');
      const noiseOffsetY = getParam(options, paramDefs, 'noiseOffsetY');

      return {
        u_noiseScale: noiseScale,
        u_baseNoiseScale: 0.004, // noiseScale slider defaultValue — center anchor
        u_warpScale: warpScale,
        u_octaves: octaves,
        u_noiseOffsetX: noiseOffsetX,
        u_noiseOffsetY: noiseOffsetY,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand, colorScheme } = options;
    // Seed-randomize every static (non-motion-offset) key — same rule the
    // viewer's getEffectiveParams/displayParams use, so every surface agrees.
    // `noiseOffsetX`/`noiseOffsetY` are excluded automatically (symmetric
    // motion-offset sliders, default 0).
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    // GPU-parity note (pgen#4408): createNoise2D consumes exactly 255 PRNG draws
    // (its 256-entry Fisher-Yates table), so the shuffle inside
    // setupPatternColors below does NOT sit at the standard cyclic PRNG
    // position that `resolveGpuPaletteSlots` replays. Do not hoist the colour
    // call above this line "to conform" — that reseeds the entire noise field
    // for every seed. The GPU replay burns the noise table instead.
    const noise = createNoise2D(rand);

    const { bg, fgColors } = setupPatternColors(options);

    // Granularity Refactor (pgen#2096): noiseScale slider drives granularity
    // directly; former `* zoom` / `/ zoom` factors dropped (cancelled in the
    // warp product → byte-identical at zoom=1).
    const noiseScale = getParam(options, paramDefs, 'noiseScale');
    // Granularity Root Point: anchor the noiseScale zoom about the canvas center.
    // baseNoiseScale is the slider's neutral reference (its defaultValue); the
    // recenter term is (noiseScale − baseNoiseScale)-shaped so it vanishes when
    // noiseScale equals its default. Mirrors the GPU idiom in domain-warp.frag.
    const BASE_NOISE_SCALE = 0.004; // noiseScale slider defaultValue
    const gcx = width / 2;
    const gcy = height / 2;
    const warpStrength = getParam(options, paramDefs, 'warpStrength');
    const octaves = getParam(options, paramDefs, 'octaves');
    // Offset coords injected into the first warp. Read straight from params
    // (default 0). When a modulation is active the host pre-pass has already
    // resolved these to the per-frame value; with no modulation they are 0 and
    // the cascade is identical to the old static pattern.
    const offsetX = getParam(options, paramDefs, 'noiseOffsetX');
    const offsetY = getParam(options, paramDefs, 'noiseOffsetY');

    // Render pixel-by-pixel using ImageData for performance
    const imageData = ctx.createImageData(width, height);
    const data = imageData.data;

    // Pre-parse palette colors. The slice/pad-to-7 pair is the canonical
    // GPU-parity recipe (pgen#4365): domain-warp.frag hard-codes PALETTE_LEN 8, so
    // a short user palette (validateScheme allows 2..7 colors) must still
    // resolve to exactly 7 foreground entries or the two lanes bucket
    // `normalized` differently. `resolveGpuPaletteSlots` mirrors this rule.
    const fg = fgColors.slice(0, 7).map((hex) => hexToRgb(hex) as [number, number, number]);
    while (fg.length < 7) fg.push(fg[fg.length % Math.max(1, fg.length)] ?? [128, 128, 128]);
    const parsedColors = [hexToRgb(bg), ...fg];

    // Adaptive step: larger canvases use bigger steps for performance
    // At 1200px: step=2 (original quality), at 3600px: step=6, at 7200px: step=12
    const step = Math.max(2, Math.round(Math.min(width, height) / 600));

    for (let y = 0; y < height; y += step) {
      for (let x = 0; x < width; x += step) {
        // Center-anchored noise coord (Granularity Root Point). At
        // noiseScale == baseNoiseScale this reduces to x * noiseScale exactly.
        const nx = (x - gcx) * noiseScale + gcx * BASE_NOISE_SCALE;
        const ny = (y - gcy) * noiseScale + gcy * BASE_NOISE_SCALE;

        // First warp layer — the offset is injected here. Adding it to both
        // warpX and warpY sample coords drifts the inner field; with the
        // default preset the offset traces a circle in noise space.
        const warpX = fbm(noise, nx + offsetX, ny + offsetY, octaves) * warpStrength * noiseScale;
        const warpY = fbm(noise, nx + offsetX + 5.2, ny + offsetY + 1.3, octaves) * warpStrength * noiseScale;

        // Second warp layer (domain warp)
        const warpX2 = fbm(noise, nx + warpX + 1.7, ny + warpY + 9.2, octaves) * warpStrength * noiseScale;
        const warpY2 = fbm(noise, nx + warpX + 8.3, ny + warpY + 2.8, octaves) * warpStrength * noiseScale;

        // Final value
        const val = fbm(noise, nx + warpX2, ny + warpY2, octaves);

        // Map to color index (normalize from [-1,1] to [0, numColors-1])
        const normalized = (val + 1) / 2;
        const colorIdx = Math.floor(normalized * (parsedColors.length - 1));
        const clampedIdx = Math.max(0, Math.min(parsedColors.length - 1, colorIdx));
        const [r, g, b] = parsedColors[clampedIdx];

        // Fill the step x step block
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
