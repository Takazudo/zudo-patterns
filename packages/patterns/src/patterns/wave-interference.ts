import type {
  ParamDef,
  ParamModulation,
  PatternGenerator,
  PatternOptions,
} from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { hexToRgb } from '@takazudo/zudo-patterns-sdk';
import { getStaticParamKeys, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternColors } from '@takazudo/zudo-patterns-sdk/setup';
import { hash21 } from '@takazudo/zudo-patterns-sdk/gpu-parity';
// GPU module inherited from wave-interference-drift twin. The .frag source is
// loaded lazily via `loadFragSource` (a per-pattern dynamic import) so it stays
// out of the eager bundle (pgen#3485). The .frag file is the user-source half of the assembled shader;
// the runtime side (use-gpu-canvas hook) wraps it with the standard lib chunks
// via assembleShader() before compile.

const PATTERN_NAME = 'wave-interference';
const MAX_SOURCES = 12;
const TWO_PI = Math.PI * 2;

export interface WaveInterferenceSource {
  readonly xUnit: number;
  readonly yUnit: number;
  readonly frequency: number;
  readonly phase: number;
  readonly amplitude: number;
}

/**
 * Resolve the canonical source field shared by Canvas and WebGL.
 *
 * Source positions, phases, and amplitudes deliberately depend only on the
 * stable source index. Parameters change the active prefix and its frequency,
 * so smooth frequency/frequency-spread modulation cannot make source points
 * teleport between frames. Values are narrowed to float32 before either lane
 * consumes them: WebGL uniforms do that implicitly, while keeping the CPU copy
 * explicit avoids a second, subtly different source model.
 */
function resolveWaveInterferenceSource(
  sourceIndex: number,
  baseFrequency: number,
  frequencySpread: number,
): WaveInterferenceSource {
  const key = Math.fround(sourceIndex + 0.5);
  const xUnit = hash21(key, 11.125);
  const yUnit = hash21(key, 23.375);
  const frequencyUnit = hash21(key, 37.625);
  const phaseUnit = hash21(key, 53.875);
  const amplitudeUnit = hash21(key, 71.125);
  return {
    xUnit,
    yUnit,
    frequency: Math.fround(baseFrequency + frequencyUnit * baseFrequency * frequencySpread),
    phase: Math.fround(phaseUnit * TWO_PI),
    amplitude: Math.fround(0.3 + amplitudeUnit * 0.7),
  };
}

export function resolveWaveInterferenceSources(
  sourceCount: number,
  baseFrequency: number,
  frequencySpread: number,
): readonly WaveInterferenceSource[] {
  const activeCount = Math.max(0, Math.min(MAX_SOURCES, Math.round(sourceCount)));
  return Array.from(
    { length: activeCount },
    (_, sourceIndex) => resolveWaveInterferenceSource(sourceIndex, baseFrequency, frequencySpread),
  );
}

// GPU_FREQ_SPREAD constant removed: freqSpread is now an exposed param (pgen#2462),
// so buildUniforms reads getParam(options, paramDefs, 'freqSpread') directly,
// unifying CPU and GPU behaviour. The hashString import is no longer needed.

/**
 * Param Modulation unification (pgen#2056, Batch 3).
 *
 * `paramDefs` carries the original two STATIC sliders PLUS one new
 * `modulatable` phase-offset slider, `wavePhase`. This global phase is
 * subtracted from each source's static phase offset — exactly where the old
 * `wave-interference-drift` injected its `globalPhase` sweep. With `wavePhase`
 * at 0 the pattern uses the static canonical source field.
 *
 * Range note: the legacy globalPhase swept 0→2π per loop. A [-2π, 2π] range
 * (≈ [-6.3, 6.3], step 0.1, default 0) comfortably holds ±2π with headroom.
 */
// Modulation audit (pgen#2185/pgen#2190): all sliders modulatable (expose-all).
// Profiles via heuristic — sourceCount → structural ("count" needle + int step),
// frequency → smooth (float; A-type granularity LABEL but no `granularity` flag, so
// NOT 'granularity'), wavePhase → smooth (the wave-phase motion carrier).
const paramDefs: ParamDef[] = [
  { key: 'sourceCount', label: 'Source Count', type: 'slider', min: 2, max: 12, step: 1, defaultValue: 6 },
  { key: 'frequency', label: 'Frequency (Granularity)', type: 'slider', min: 0.005, max: 0.15, step: 0.005, defaultValue: 0.04 },
  { key: 'wavePhase', label: 'Wave Phase', type: 'slider', min: -6.5, max: 6.5, step: 0.1, defaultValue: 0 },
  // freqSpread: frequency spread between sources, drawn once per render (formerly 0.5 + rand()*2.0).
  // Also unifies CPU/GPU behaviour — GPU previously used a hash-derived constant. (pgen#2462)
  { key: 'freqSpread', label: 'Frequency Spread', type: 'slider', min: 0.5, max: 2.5, step: 0.1, defaultValue: 1.5, advanced: true },
];

/**
 * Default modulation preset reproducing wave-interference-drift–style motion
 * (pgen#2056, spec §9 row 10). The old drift applied
 *   `globalPhase = 2πτ`
 * as a phase subtracted from each source (scaled by per-source integer speed).
 *
 * The new modulatable `wavePhase` captures the global phase. A sine LFO at
 * rate = 2 (a representative mid-range value from the old speed {1,2,3}) with
 * depth = 2π produces smooth, seamless oscillation of the interference pattern.
 *
 * Rate 2 is chosen as a good representative: it gives two full interference
 * cycles per loop — visible motion that doesn't feel static (rate 1) or hectic
 * (rate 3). The user can dial up/down via the modulation editor.
 *
 * NOTE on parity: the default preset does NOT exactly reproduce the old drift's
 * linear-sawtooth globalPhase sweep (which used a sawtooth on phase, not sine).
 * Instead it provides a sinusoidally-modulated phase that is musically related
 * but visually smoother. Test (b) verifies modulation-engine parity (preset ==
 * manual sine injection) on the SAME unified pattern field — not against the
 * old drift output, which used a different rand stream.
 */
const WAVE_PHASE_DEPTH = 2 * Math.PI; // 2π — full phase range
const defaultModulations: Record<string, ParamModulation> = {
  wavePhase: {
    paramKey: 'wavePhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sine', rate: 2, phase: 0 }],
    depths: [WAVE_PHASE_DEPTH],
  },
};

/**
 * Wave Interference pattern — Multiple sine wave sources at random positions,
 * summed to create interference patterns with concentric ring overlaps.
 *
 * Unified from the former static `wave-interference` + animated
 * `wave-interference-drift` (pgen#2056, Batch 3). Drift motion now lives in the
 * modulatable `wavePhase` slider driven by `defaultModulations`.
 */
// scheme-mode: cyclic — interference colors from fg pool
export const waveInterference: PatternGenerator = {
  name: PATTERN_NAME,
  schemeMode: 'cyclic',
  displayName: 'Wave Interference',
  description: 'Overlapping sine wave sources creating interference patterns',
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
  // perf score inherited from the former wave-interference-drift twin.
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
   * The `u_wavePhase` uniform is the already-modulated per-frame value: the
   * host (`use-gpu-canvas`) runs `resolveModulatedParams` before calling
   * `buildUniforms`, so `getParam` here reads the resolved phase for the
   * current frame. The shader contains NO time math.
   */
  gpu: {
    loadFragSource: () => import('./wave-interference.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const sourceCount = Math.max(
        0,
        Math.min(MAX_SOURCES, Math.round(getParam(options, paramDefs, 'sourceCount'))),
      );
      // Granularity (pgen#2098): frequency IS the granularity control now (A-type
      // relabel); the former global zoom multiplier is dropped.
      const baseFreq = getParam(options, paramDefs, 'frequency');
      const wavePhase = getParam(options, paramDefs, 'wavePhase');
      // freqSpread now reads from the exposed param, unifying CPU/GPU behaviour. (pgen#2462)
      const freqSpread = getParam(options, paramDefs, 'freqSpread');

      // The GPU runtime does not expose the slug PRNG to buildUniforms (its
      // PatternOptions.rand is intentionally a stub). Resolve the source field
      // here instead of asking GLSL to invent a second hash-based topology.
      // Bind every declared array element so changing sourceCount between
      // animation frames cannot reveal stale uniform values.
      const allSources = Array.from(
        { length: MAX_SOURCES },
        (_, sourceIndex) => resolveWaveInterferenceSource(sourceIndex, baseFreq, freqSpread),
      );
      const sourceUniforms: Record<string, number | number[]> = {};
      for (let i = 0; i < MAX_SOURCES; i++) {
        const source = allSources[i]!;
        sourceUniforms[`u_sources[${i}]`] = [
          source.xUnit,
          source.yUnit,
          source.frequency,
          source.phase,
        ];
        sourceUniforms[`u_amplitudes[${i}]`] = source.amplitude;
      }
      const totalAmplitude = Math.fround(
        allSources.slice(0, sourceCount).reduce((sum, source) => sum + source.amplitude, 0),
      );

      return {
        u_sourceCount: sourceCount,
        u_wavePhase: wavePhase,
        u_totalAmplitude: totalAmplitude,
        ...sourceUniforms,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    // Seed-randomize every static (non-motion-offset) key — same rule the
    // viewer's getEffectiveParams/displayParams use, so every surface agrees.
    // `wavePhase` is excluded automatically (symmetric motion-offset slider,
    // default 0).
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));

    const { bg, fgColors } = setupPatternColors(options);

    // Frequency spread factor — drawn from the exposed param (formerly 0.5 + rand()*2.0).
    // getStaticParamKeys includes 'freqSpread' so randomizeDefaults consumed the rand(). (pgen#2462)
    const freqSpread = getParam(options, paramDefs, 'freqSpread');

    // Resolve the same normalized source table uploaded by buildUniforms.
    // Keeping coordinates normalized lets both paths scale it to the current
    // source resolution while preserving the same global topology.
    const sourceCount = getParam(options, paramDefs, 'sourceCount');
    const baseFreq = getParam(options, paramDefs, 'frequency');
    const sources = resolveWaveInterferenceSources(sourceCount, baseFreq, freqSpread);

    // Global wave phase offset. Read straight from params (default 0). When a
    // modulation is active the host pre-pass has already resolved this to the
    // per-frame value; with no modulation it is 0 and the canonical field is static.
    const wavePhase = getParam(options, paramDefs, 'wavePhase');

    // Pre-parse all palette colors. The slice/pad-to-7 pair is the canonical
    // GPU-parity recipe (pgen#4365): wave-interference.frag hard-codes
    // PALETTE_SIZE 8, so a short user palette (validateScheme allows 2..7
    // colors) must still resolve to exactly 7 foreground entries or the two
    // lanes bucket `normalized` differently. `resolveGpuPaletteSlots` in the
    // viewer mirrors this rule byte-for-byte.
    const fg = fgColors.slice(0, 7).map((hex) => hexToRgb(hex) as [number, number, number]);
    while (fg.length < 7) fg.push(fg[fg.length % Math.max(1, fg.length)] ?? [128, 128, 128]);
    const allColors = [hexToRgb(bg), ...fg];

    // Total amplitude sum for accurate normalization
    const totalAmplitude = Math.fround(sources.reduce((s, src) => s + src.amplitude, 0));

    const imageData = ctx.createImageData(width, height);
    const data = imageData.data;

    // Adaptive step: larger canvases use bigger steps for performance
    // At 1200px: step=1 (original quality), at 2400px: step=2, at 7200px: step=6
    const step = Math.max(1, Math.round(Math.min(width, height) / 1200));

    for (let y = 0; y < height; y += step) {
      for (let x = 0; x < width; x += step) {
        // Sum sine waves from all sources (with per-source amplitude).
        // The wavePhase offset is subtracted from each source's static phase —
        // exactly where the old drift injected `globalPhase * speed`.
        let sum = 0;
        for (const src of sources) {
          const dx = x - src.xUnit * width;
          const dy = y - src.yUnit * height;
          const dist = Math.sqrt(dx * dx + dy * dy);
          sum += src.amplitude * Math.sin(dist * src.frequency + src.phase - wavePhase);
        }

        // Normalize sum to [0, 1] using actual amplitude sum for full palette range
        const normalized = (sum / totalAmplitude + 1) / 2;

        // Map to color index
        const colorIdx = Math.floor(normalized * (allColors.length - 1));
        const clampedIdx = Math.max(0, Math.min(allColors.length - 1, colorIdx));
        const [r, g, b] = allColors[clampedIdx];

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
