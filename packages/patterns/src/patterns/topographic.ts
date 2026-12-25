import type {
  ParamDef,
  ParamModulation,
  PatternGenerator,
  PatternOptions,
} from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { createNoise2D, fbm, hashString } from '@takazudo/zudo-patterns-sdk';
import { hexToRgb } from '@takazudo/zudo-patterns-sdk';
import { getStaticParamKeys, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternColors, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';
import { hash22 } from '@takazudo/zudo-patterns-sdk/gpu-parity';
import { valueNoise2D } from '@takazudo/zudo-patterns-sdk/gpu-parity';
// GPU module. The .frag source is loaded lazily via `loadFragSource` (a
// per-pattern dynamic import) so it stays out of the eager bundle (pgen#3485).

const PATTERN_NAME = 'topographic';
const BASE_NOISE_SCALE = 0.004;
const FIELD_OFFSET_RANGE = 64;
const MAX_OCTAVES = 8;
const HEIGHT_CONTRAST = 2;
const f = Math.fround;

export interface TopographicParityField {
  readonly noiseOffset: readonly [number, number];
}

/**
 * Resolve the terrain origin from values that both render lanes receive.
 *
 * GPU buildUniforms intentionally has no seeded PRNG (the dispatcher supplies
 * a zero stub), so the former CPU-only late rand() offset could never identify
 * the same terrain. Hashing the seed-resolved structural params gives both
 * lanes one stable origin without adding a transport-only parameter. Only the
 * stepped structural counts participate: hashing smooth noiseScale/fbmGain
 * would turn their modulation into discontinuous terrain jumps.
 */
export function resolveTopographicParityField(options: PatternOptions): TopographicParityField {
  const structuralKey = [
    getParam(options, paramDefs, 'contourLevels'),
    getParam(options, paramDefs, 'octaves'),
  ].join(':');
  const paritySeed = f(hashString(`${PATTERN_NAME}:${structuralKey}`) / 0x1_0000_0000);
  const [offsetX, offsetY] = hash22(paritySeed, 23);
  return {
    noiseOffset: [f(offsetX * FIELD_OFFSET_RANGE), f(offsetY * FIELD_OFFSET_RANGE)],
  };
}

/** Float32 CPU twin of topographic.frag's parity-safe value-noise fBm. */
export function sampleTopographicParityFbm(
  x: number,
  y: number,
  octaves: number,
  gain: number,
): number {
  let sum = 0;
  let normalizer = 0;
  let amplitude = 1;
  let frequency = 1;
  const octaveCount = Math.max(1, Math.min(MAX_OCTAVES, Math.floor(octaves)));
  const resolvedGain = f(gain);
  for (let i = 0; i < octaveCount; i++) {
    const noise = valueNoise2D(f(x * frequency), f(y * frequency));
    sum = f(sum + f(amplitude * noise));
    normalizer = f(normalizer + amplitude);
    frequency = f(frequency * 2);
    amplitude = f(amplitude * resolvedGain);
  }
  const signed = f(f(f(sum / normalizer) * 2) - 1);
  return Math.max(-1, Math.min(1, f(signed * HEIGHT_CONTRAST)));
}

function sampleCoordinate(
  pixel: number,
  center: number,
  noiseScale: number,
  origin: number,
  contourOffset: number,
): number {
  return f(
    f(f(f(pixel - center) * noiseScale) + f(center * BASE_NOISE_SCALE))
      + f(origin + contourOffset),
  );
}

/**
 * Param Modulation unification (pgen#2054, batch 1).
 *
 * `paramDefs` carries the original three STATIC sliders PLUS two new
 * `modulatable` motion-coordinate sliders, `contourOffsetX` / `contourOffsetY`.
 * These offsets are fed into the fbm sample coord — exactly where the
 * old `topographic-drift` injected its `circularTimeOffset`. With both at 0 the
 * pattern is the original static topographic.
 *
 * Range note: the legacy `timeRadius` default was 2, so the drift swept the
 * offset over ±2 around 0. A [-6, 6] range (step 0.5, default 0)
 * comfortably holds that ±2 swing with headroom.
 */
// Modulation audit (pgen#2185/pgen#2190): all sliders modulatable (expose-all).
// noiseScale → smooth (float; A-type granularity LABEL but no `granularity` flag,
// so NOT 'granularity'). contourLevels / octaves → stepped (int; detail/quality
// counts — banding levels and fbm octaves, not entity counts that re-seed layout —
// so heuristic-default 'stepped' is kept, not forced structural). contourOffsetX/Y
// are the existing motion carriers → smooth.
const paramDefs: ParamDef[] = [
  { key: 'noiseScale', label: 'Noise Scale (Granularity)', type: 'slider', min: 0.001, max: 0.015, step: 0.001, defaultValue: 0.004 },
  { key: 'contourLevels', label: 'Contour Levels', type: 'slider', min: 4, max: 32, step: 1, defaultValue: 16 },
  { key: 'octaves', label: 'Octaves', type: 'slider', min: 2, max: 8, step: 1, defaultValue: 5 },
  { key: 'contourOffsetX', label: 'Contour Offset X', type: 'slider', min: -6, max: 6, step: 0.5, defaultValue: 0 },
  { key: 'contourOffsetY', label: 'Contour Offset Y', type: 'slider', min: -6, max: 6, step: 0.5, defaultValue: 0 },
  // Exposed hidden params (pgen#2461): color rotation (seedRandomize select) and fbm gain slider.
  // colorRotation: CPU path uses rand() for per-seed rotation; GPU path applies u_colorRotation
  // uniform to the palette index so GPU rendering reflects the param (CPU/GPU parity restored).
  { key: 'colorRotation', label: 'Color Rotation', type: 'select', options: Array.from({ length: 7 }, (_, i) => ({ value: i, label: String(i) })), defaultValue: 0, advanced: true },
  // fbm lacunarity is structurally 2; gain 0.5 is stylistically adjustable.
  // GPU path gets u_fbmGain uniform plumbed through topographic.frag.
  { key: 'fbmGain', label: 'Terrain Roughness', type: 'slider', min: 0.1, max: 0.9, step: 0.05, defaultValue: 0.5, advanced: true },
];

/**
 * Default modulation preset reproducing the legacy `topographic-drift` motion
 * (pgen#2054, spec §9 row 5). The old drift injected
 * `(cos 2πτ, sin 2πτ) · timeRadius` (timeRadius default 2) into the fbm sample.
 *
 * PHASE-PAIR (locked, matches Wave 4 template):
 *   - contourOffsetX = cos(2πτ)·2  →  sine LFO, phase 0.25 (sin(2π(τ+0.25)) === cos(2πτ))
 *   - contourOffsetY = sin(2πτ)·2  →  sine LFO, phase 0   (sin(2π(τ+0)) === sin(2πτ))
 */
const DRIFT_DEPTH = 2; // legacy timeRadius default
const defaultModulations: Record<string, ParamModulation> = {
  contourOffsetX: {
    paramKey: 'contourOffsetX',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sine', rate: 1, phase: 0.25 }],
    depths: [DRIFT_DEPTH],
  },
  contourOffsetY: {
    paramKey: 'contourOffsetY',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sine', rate: 1, phase: 0 }],
    depths: [DRIFT_DEPTH],
  },
};

/**
 * Topographic pattern — parity-safe value noise rendered as contour lines.
 *
 * Unified from the former static `topographic` + animated `topographic-drift`
 * (pgen#2054, batch 1). The drift motion lives in two modulatable offset sliders
 * driven by `defaultModulations`. pgen#4742 intentionally changes the pre-1.0
 * terrain so Canvas2D and GLSL share one deterministic height field.
 */
// scheme-mode: cyclic — contour ring colors from fg pool
export const topographic: PatternGenerator = {
  name: PATTERN_NAME,
  schemeMode: 'cyclic',
  // The noise field is created BEFORE setupPatternColors — see the
  // GPU-parity note at the createNoise2D call in generate() below.
  cyclicReplay: 'noise2d',
  displayName: 'Topographic',
  description: 'Contour map lines from a layered noise height field',
  paramDefs,
  defaultModulations,
  // Kept as a legacy hint so chooseRenderPath still routes the unified pattern
  // to GPU during the transition (spec §9 AnimatableMeta note).
  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },
  // perf score inherited from the former topographic-drift twin (C2 audit).
  perfScore: {
    reference: { isolated_p75_ms: 0.2, composite_4_p75_ms: 0.4 },
    tier: 'low',
  },

  /**
   * GPU acceleration module. When the dispatcher reports
   * `webgl2 + highp + !forceCpu`, the runtime renders this fragment shader
   * instead of running `generate()`.
   *
   * The offset uniforms (`u_contourOffsetX` / `u_contourOffsetY`) are the
   * already-modulated per-frame values. The shader contains NO time math.
   */
  gpu: {
    loadFragSource: () => import('./topographic.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      // Params were seed-resolved at the host boundary. Do not re-randomize
      // here: the GPU dispatcher deliberately supplies `rand: () => 0`.
      // Granularity (pgen#2098): noiseScale IS the granularity control now (A-type
      // relabel); the former global zoom multiplier is dropped.
      const noiseScale = getParam(options, paramDefs, 'noiseScale');
      const contourLevels = getParam(options, paramDefs, 'contourLevels');
      const octaves = Math.max(
        1,
        Math.min(MAX_OCTAVES, Math.floor(getParam(options, paramDefs, 'octaves'))),
      );
      // Already-modulated offsets (resolveModulatedParams ran host-side).
      const contourOffsetX = getParam(options, paramDefs, 'contourOffsetX');
      const contourOffsetY = getParam(options, paramDefs, 'contourOffsetY');
      // Exposed hidden params (pgen#2461): colorRotation shifts palette index in shader;
      // fbmGain controls terrain roughness (lacunarity stays 2.0 per existing spec).
      const colorRotation = getParam(options, paramDefs, 'colorRotation');
      const fbmGain = getParam(options, paramDefs, 'fbmGain');
      const { noiseOffset } = resolveTopographicParityField(options);

      return {
        u_noiseScale: noiseScale,
        u_baseNoiseScale: 0.004, // noiseScale slider defaultValue — center anchor
        u_contourLevels: contourLevels,
        u_octaves: octaves,
        u_contourOffsetX: contourOffsetX,
        u_contourOffsetY: contourOffsetY,
        u_colorRotation: colorRotation,
        u_fbmGain: fbmGain,
        u_noiseOffset: [...noiseOffset],
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand, colorScheme } = options;
    // Production renderer/headless boundaries stamp every static param before
    // calling generate(). Keep the direct-generator legacy path for the
    // established pre-boundary byte snapshots, while resolved compositions use
    // the common CPU/GPU field. Partial maps (notably modulation-only direct
    // calls) intentionally retain the same legacy semantics.
    const usesResolvedParityField = getStaticParamKeys(paramDefs).every(
      (key) => options.params?.[key] !== undefined,
    );
    // Seed-randomize every static (non-motion-offset) key — same rule the
    // viewer's getEffectiveParams/displayParams use, so every surface agrees.
    // `contourOffsetX`/`contourOffsetY` are excluded automatically (symmetric
    // motion-offset sliders, default 0).
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    // GPU-parity note (pgen#4408): createNoise2D consumes exactly 255 PRNG draws
    // (its 256-entry Fisher-Yates table), so the shuffle inside
    // setupPatternColors below does NOT sit at the standard cyclic PRNG
    // position that `resolveGpuPaletteSlots` replays. Do not hoist the colour
    // call above this line "to conform" — that changes the cyclic palette.
    // Retain the canonical 255-draw noise-table burn even though terrain now
    // uses parity-safe value noise. resolveGpuPaletteSlots replays this exact
    // prefix before shuffling the cyclic foreground palette.
    const noise = createNoise2D(rand);

    const { bg, fgColors } = setupPatternColors(options);

    // Granularity (pgen#2098): noiseScale IS the granularity control now (A-type
    // relabel); the former global zoom multiplier is dropped.
    const noiseScale = getParam(options, paramDefs, 'noiseScale');
    // Granularity Root Point: anchor the noiseScale zoom about the canvas center
    // instead of the top-left. baseNoiseScale is the slider's neutral reference
    // (its defaultValue); the recenter term is (noiseScale − baseNoiseScale)-
    // shaped, so it vanishes when noiseScale == its default. Mirrors the GPU idiom.
    const gcx = width / 2;
    const gcy = height / 2;
    const contourLevels = getParam(options, paramDefs, 'contourLevels');
    const contourStep = 2 / contourLevels;
    const octaves = getParam(options, paramDefs, 'octaves');

    // Offset coords injected into the fbm sample. Read straight from params
    // (default 0). When a modulation is active the host pre-pass has already
    // resolved these to the per-frame value; with no modulation they are 0.
    const contourOffX = getParam(options, paramDefs, 'contourOffsetX');
    const contourOffY = getParam(options, paramDefs, 'contourOffsetY');

    const parityField = usesResolvedParityField
      ? resolveTopographicParityField(options)
      : undefined;
    // These late draws are part of the pre-boundary CPU byte snapshot. They do
    // not affect cyclic color replay because the palette shuffle already ran.
    const legacyOffsetX = usesResolvedParityField ? 0 : rand() * 1000;
    const legacyOffsetY = usesResolvedParityField ? 0 : rand() * 1000;

    // colorRotation is now a seedRandomized param (exposed hidden param pgen#2461).
    // randomizeDefaults draws one rand() for it (via getStaticParamKeys),
    // replacing the former inline Math.floor(rand() * fgColors.length) call.
    const colorRotation = getParam(options, paramDefs, 'colorRotation');

    const fbmGain = getParam(options, paramDefs, 'fbmGain');

    // H3 (pgen#1221) — reuse the ImageData buffer for the height field.
    const imageData = ctx.createImageData(width, height);
    const data = imageData.data;
    const heightField = new Float32Array(data.buffer, data.byteOffset, width * height);

    // First pass — populate height field. The contour offset is added to the
    // *scaled* sample coordinate, shifting the sampled position in noise space.
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        heightField[y * width + x] = parityField
          ? sampleTopographicParityFbm(
              sampleCoordinate(x, gcx, noiseScale, parityField.noiseOffset[0], contourOffX),
              sampleCoordinate(y, gcy, noiseScale, parityField.noiseOffset[1], contourOffY),
              octaves,
              fbmGain,
            )
          : fbm(
              noise,
              (x - gcx + legacyOffsetX) * noiseScale + gcx * BASE_NOISE_SCALE + contourOffX,
              (y - gcy + legacyOffsetY) * noiseScale + gcy * BASE_NOISE_SCALE + contourOffY,
              octaves,
              2,
              fbmGain,
            );
      }
    }

    // Parse colors for pixel operations (with seed-based rotation). The
    // slice/pad-to-7 pair is the canonical GPU-parity recipe (pgen#4365):
    // topographic.frag hard-codes FG_COUNT 7, so a short user palette
    // (validateScheme allows 2..7 colors) must still resolve to exactly 7
    // foreground entries or the two lanes land on a different contour colour —
    // and a rotation >= the palette length silently degraded to no rotation at
    // all. `resolveGpuPaletteSlots` mirrors this rule. Rotating the parsed
    // triples is equivalent to rotating the hex list beforehand.
    const fg = fgColors.slice(0, 7).map((hex) => hexToRgb(hex) as [number, number, number]);
    while (fg.length < 7) fg.push(fg[fg.length % Math.max(1, fg.length)] ?? [128, 128, 128]);
    const rotation = wrapIndex(Math.trunc(colorRotation), fg.length);
    const parsedFg = [...fg.slice(rotation), ...fg.slice(0, rotation)];
    const [bgR, bgG, bgB] = hexToRgb(bg);

    // Second pass — read heights, write pixel bytes.
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const val = heightField[y * width + x];
        const valRight = x < width - 1 ? heightField[y * width + x + 1] : val;
        const valDown = y < height - 1 ? heightField[(y + 1) * width + x] : val;

        const levelVal = parityField
          ? Math.floor(f(f(val + 1) * f(contourLevels * 0.5)))
          : Math.floor((val + 1) / contourStep);
        const levelRight = parityField
          ? Math.floor(f(f(valRight + 1) * f(contourLevels * 0.5)))
          : Math.floor((valRight + 1) / contourStep);
        const levelDown = parityField
          ? Math.floor(f(f(valDown + 1) * f(contourLevels * 0.5)))
          : Math.floor((valDown + 1) / contourStep);

        const idx = (y * width + x) * 4;
        if (levelVal !== levelRight || levelVal !== levelDown) {
          const colorIndex = wrapIndex(levelVal, parsedFg.length);
          const [r, g, b] = parsedFg[colorIndex];
          data[idx] = r;
          data[idx + 1] = g;
          data[idx + 2] = b;
          data[idx + 3] = 255;
        } else {
          data[idx] = bgR;
          data[idx + 1] = bgG;
          data[idx + 2] = bgB;
          data[idx + 3] = 255;
        }
      }
    }

    ctx.putImageData(imageData, 0, 0);
  },
};
