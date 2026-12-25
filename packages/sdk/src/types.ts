import type { ColorScheme } from './color-schemes.js';
import type { ModulationProfile } from './modulation-profile.js';
import type { ParamModulation } from './param-modulation.js';

/**
 * GPU acceleration module attached to a pattern. Sub-tasks 1.2-1.7 fill in
 * the runtime that consumes this contract; this stub owns the type shape.
 */
export interface GpuPatternModule {
  /**
   * Lazily loads the GLSL fragment shader source, resolving to the raw shader
   * text. Implemented per-pattern as a dynamic import
   * (`() => import('./name.frag?raw').then((m) => m.default)`) so each shader
   * lands in its own lazy chunk and stays OUT of the eager JS bundle — the
   * 564 GLSL sources (~2.4MB) only load when the GPU path is actually chosen
   * for that pattern (pgen#3485). The dynamic-import module is cached by the
   * bundler, so repeat calls resolve without re-fetching.
   */
  loadFragSource: () => Promise<string>;
  /** Stable program-cache key for the GpuRuntime program cache. */
  programName: string;
  /**
   * Optional uniform builder. Receives the same PatternOptions a CPU pattern
   * would receive and returns a uniform map keyed by GLSL uniform name.
   * The runtime handles standard uniforms (u_resolution, u_timeSec, u_seed,
   * u_palette[24] — 8 colours x 3 channels) automatically; this returns
   * pattern-specific uniforms only.
   */
  buildUniforms?: (options: PatternOptions) => Record<string, number | number[]>;
}

/**
 * Options passed to every pattern generator function.
 */
export interface PatternOptions {
  /** Canvas width in pixels */
  width: number;
  /** Canvas height in pixels */
  height: number;
  /** Seeded PRNG function returning 0-1 */
  rand: () => number;
  /** Active color scheme */
  colorScheme: ColorScheme;
  /**
   * Pattern-specific logical/UI parameter values. Slider values are interpreted
   * within their ParamDef bounds; renderer-only effective values (for example
   * oversample compensation beyond those bounds) are carried separately in an
   * opaque symbol context and are available only through getParam().
   */
  params?: Record<string, number>;
  /**
   * Animation frame index (0-based). When absent or undefined the generator
   * must produce the same output as if frameIndex were 0 — i.e. the
   * non-animated still frame.
   */
  frameIndex?: number;
  /**
   * Elapsed time in seconds corresponding to the current frame. Provided as
   * a convenience alongside `frameIndex` for generators that prefer
   * time-based interpolation. When absent the generator falls back to the
   * still-frame output.
   */
  timeSec?: number;
}

/**
 * Discriminated union for pattern parameter definitions.
 * All values are numbers — selects encode choices as numeric values, toggles as 0/1.
 */
export type ParamDef = SliderParamDef | SelectParamDef | ToggleParamDef;

interface ParamDefBase {
  /** Machine-readable key, matches the key in options.params */
  key: string;
  /** Human-readable label for the UI */
  label: string;
  /**
   * Params infra (pgen#2441). When true, this parameter is shown inside a collapsed
   * "Advanced" section in the UI rather than the main parameter list.
   * Purely a UI placement hint — no effect on PRNG draws or rendering.
   */
  advanced?: boolean;
}

export interface SliderParamDef extends ParamDefBase {
  type: 'slider';
  min: number;
  max: number;
  step: number;
  defaultValue: number;
  /**
   * Pattern Granularity Refactor (pgen#2095). When true this slider is the
   * pattern's GRANULARITY control (the former global "zoom" knob, now
   * per-pattern) — the identity consumed by the render-path oversample
   * compensation (`getGranularityParamKey` in
   * `pattern-oversample-compensation.ts`). Granularity sliders now
   * seed-randomize like any other slider (pgen#3474, see `randomize-defaults.ts`);
   * this flag no longer affects PRNG draw behavior, only the oversample-
   * compensation identity. A-type patterns relabel an EXISTING
   * (seed-randomized) slider and DO NOT set this flag. The default value MUST
   * render identically to today's zoom=1 (i.e. 1 for B-type), with range
   * ≈0.2–5.
   */
  granularity?: boolean;
  /**
   * Modulatable Params epic (pgen#2185, pgen#2187). Optional CODE-ONLY override for the
   * param's modulation profile. When set it WINS over the heuristic in
   * getModulationProfile() (modulation-profile.ts); when absent the profile is
   * derived from `granularity`, `step`, and the key's count/density semantics.
   *
   * THIS IS NOT A PERSISTED FIELD. It lives only on the param DEF (the generator
   * source), never on a layer's serialized `modulations` — it is never read
   * from, or written into, ComposerConfig / PatternLayerData / persisted state.
   * Other subs (pgen#2191 engine, pgen#2192/pgen#2193 UI) assert this; do not serialize it.
   */
  modulationProfile?: ModulationProfile;
}

export interface SelectParamDef extends ParamDefBase {
  type: 'select';
  options: { value: number; label: string }[];
  defaultValue: number;
}

export interface ToggleParamDef extends ParamDefBase {
  type: 'toggle';
  /** 0 = off, 1 = on */
  defaultValue: 0 | 1;
}

/**
 * Perf-cost tier for an animated pattern, derived from the C2 baseline audit.
 * Boundaries: low < 5 ms isolated_p75, medium < 12 ms, high ≥ 12 ms.
 * Updated by the dead-band gate in perf-score.ts when CI re-runs the harness.
 */
export type PerfTier = 'low' | 'medium' | 'high';

/**
 * Per-pattern performance score populated from the C2 composite-load baseline.
 * Only animated patterns (those with `animatable` metadata) carry this field.
 */
export interface PerfScore {
  /** Measured p75 frame times from composite-perf-baseline.json (C2 audit). */
  reference: {
    /** Single-layer isolated p75 render time in milliseconds. */
    isolated_p75_ms: number;
    /** Four-layer composite p75 render time in milliseconds. */
    composite_4_p75_ms: number;
  };
  /** Cost tier derived from isolated_p75_ms, stabilised by the dead-band gate. */
  tier: PerfTier;
}

/**
 * Animation metadata that an animatable pattern may declare. The values
 * serve as viewer defaults and are purely advisory — callers may override
 * them for export or preview purposes.
 */
export interface AnimatableMeta {
  /** Suggested total animation duration in milliseconds. */
  defaultDurationMs: number;
  /** Suggested playback frame rate in frames per second. */
  defaultFps: number;
  /** Whether the animation loops seamlessly (frame 0 follows the last frame). */
  loopable: boolean;
}

/**
 * A pattern generator draws on a Canvas 2D context.
 */
export interface PatternGenerator {
  /** URL-safe slug name for CLI --type flag */
  name: string;
  /** Human-readable display name */
  displayName: string;
  /** Short description */
  description: string;
  /** Parameter definitions for the viewer UI */
  paramDefs?: ParamDef[];
  /**
   * Optional animation metadata. Absence means the pattern is static and
   * does not respond to `frameIndex` / `timeSec` in `PatternOptions`.
   */
  animatable?: AnimatableMeta;
  /**
   * Optional GPU acceleration module. When present the GpuRuntime (sub-tasks
   * 1.2-1.7) can render via WebGL instead of Canvas 2D. A pattern that declares
   * `gpu` MUST also implement `generate` (CPU fallback) — the registry assertion
   * in packages/patterns enforces this at module-init time.
   */
  gpu?: GpuPatternModule;
  /**
   * Per-pattern performance cost score. Present only for animated patterns
   * (those that declare `animatable`). Non-animated patterns leave this undefined.
   * The registry assertion assertAnimatedPatternsHavePerfScore() enforces this.
   */
  perfScore?: PerfScore;
  /**
   * Foreground colour-resolution mode (GPU Palette Parity epic pgen#4362, sub
   * pgen#4364), transcribed from the `// scheme-mode: cyclic` tag on the pattern's
   * own source — a load-bearing comment predating this field (the tag is
   * documented in `docs/pattern-spec.md`).
   *
   * `'cyclic'` marks a pattern that seed-shuffles its foreground colours via
   * `setupPatternColors` (`packages/sdk/src/setup.ts`) before consuming
   * them in sequence, so the GPU lane must replay that shuffle to match — see
   * `packages/pattern-gen-viewer/src/utils/cyclic-gpu-palette.ts`.
   * **Absent ⇒ `'indexed'`.**
   *
   * ⚠️ `'indexed'` is the DEFAULT, not an assertion. It does NOT mean "this
   * pattern reads palette slots directly" — it means "not classified cyclic".
   * The source tag is free-form prose in some patterns (`rotating-squares.ts`
   * reads `// scheme-mode: per-cell fg squares over bg`), so the tag-derived
   * set undercounts the patterns that actually shuffle. A behavioural guard
   * enumerates the true divergent set and tracks the deferred remainder:
   * `packages/patterns/src/patterns/__tests__/cyclic-classification-completeness-4362.test.ts`.
   * Field ↔ tag consistency is kept honest separately by
   * `packages/patterns/src/patterns/__tests__/scheme-mode-metadata.test.ts`.
   */
  schemeMode?: 'indexed' | 'cyclic';
  /**
   * Typed discriminator for a `schemeMode: 'cyclic'` pattern whose prologue
   * burns EXTRA PRNG draws between `randomizeDefaults` and
   * `setupPatternColors` (pgen#4408/pgen#4409, epic pgen#4362). The standard cyclic
   * replay (`packages/pattern-gen-viewer/src/utils/cyclic-gpu-palette.ts`)
   * assumes `setupPatternColors` runs immediately after `randomizeDefaults`
   * with no intervening draw — pinned by
   * `cyclic-gpu-prologue-4365.test.ts`'s `PROLOGUE` regex. A pattern that
   * needs one extra, KNOWN draw in that gap sets this field instead of
   * silently breaking that assumption; `resolveGpuPaletteSlots` branches on
   * it to replay the exact same extra draw before shuffling.
   *
   * `'noise2d'` — the gap statement is `const noise = createNoise2D(rand);`.
   * `createNoise2D` builds a 256-entry Fisher-Yates permutation table,
   * consuming exactly 255 draws regardless of palette/params/seed
   * (`packages/sdk/src/noise.ts`). Reordering so the shuffle runs first
   * would reseed the entire noise field for every seed — the maximal
   * violation of "GPU moves, CPU does not" — so the noise call must stay
   * first and the GPU replay burns the same 255 draws (via `createNoise2D`
   * itself, never a counted `rand()` loop, to keep the draw contract
   * single-sourced) before reproducing the shuffle.
   *
   * **Absent ⇒ the plain prologue** (no extra draw). Only meaningful when
   * `schemeMode === 'cyclic'`; ignored otherwise. No name-based branching —
   * `resolveGpuPaletteSlots` and the prologue guard both key off this field,
   * never a pattern-name list.
   */
  cyclicReplay?: 'noise2d';
  /**
   * Param Modulation epic (pgen#2053, spec §9). Bundled default modulation preset
   * for a pattern unified from a former `*-drift` / `*-pulse` twin. Keyed by
   * `ParamModulation.paramKey`, this preset reproduces the legacy bespoke
   * animation (e.g. the old `circularTimeOffset` drift) once the twin's time
   * math is deleted and its motion-coordinate slider drives the animation.
   *
   * Consumed by:
   *   - the per-twin composition migration (old twin config → unified pattern
   *     + this preset), and
   *   - the layer-creation paths (fresh composition / new pattern layer) so a
   *     freshly-placed unified pattern animates the way the twin did.
   *
   * IMPORTANT (spec §3 "user-set wins"): a default preset only reproduces the
   * legacy motion when the modulation CENTER for each preset-targeted param is
   * 0. Because `getEffectiveParams` seed-randomizes every slider def — including
   * the pure-offset motion sliders — the layer that ships this preset MUST also
   * set those params explicitly to 0 in `PatternLayerData.params` so the
   * center resolves to 0 (Convention 2 in the Wave 4 unification template).
   */
  defaultModulations?: Record<string, ParamModulation>;
  /** Draw the pattern onto the canvas context */
  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void;
}
