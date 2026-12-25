import type {
  ParamDef,
  ParamModulation,
  PatternGenerator,
  PatternOptions,
} from '@takazudo/zudo-patterns-sdk';
import { getRole, getParam } from '@takazudo/zudo-patterns-sdk';
import { createNoise2D } from '@takazudo/zudo-patterns-sdk';
import { hexToRgb } from '@takazudo/zudo-patterns-sdk';
import { shuffleArray } from '@takazudo/zudo-patterns-sdk';
import { getStaticParamKeys, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
// GPU module. The .frag source is loaded lazily via `loadFragSource` (a
// per-pattern dynamic import) so it stays out of the eager bundle (pgen#3485).
import { granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const PATTERN_NAME = 'glass';

/**
 * Frosted-noise amplitude in 0..255 colour units. Mirror of the inline
 * `noiseAmount` literal in `generate()` below — kept in sync so the GPU
 * shader sees the same value the CPU pattern hard-codes.
 */
const FROSTED_NOISE_AMOUNT = 15;

/**
 * Param Modulation unification (pgen#2054, batch 1).
 *
 * `paramDefs` carries the 3 original STATIC sliders PLUS two new caustic
 * sliders (`causticScale`, `causticAmount`) and two new `modulatable`
 * motion-coordinate sliders (`noiseOffsetX`, `noiseOffsetY`).
 *
 * `noiseOffsetX`/`noiseOffsetY` are excluded from seed-randomization
 * automatically — they are symmetric motion-offset sliders (default 0,
 * `getStaticParamKeys`, pgen#3592). `causticScale`/`causticAmount` are ordinary
 * sliders and DO seed-randomize like every other static key.
 *
 * CRITICAL: When `causticAmount == 0`, we must NOT call `createNoise2D(rand)`
 * because the original static `glass.ts` never called it. Calling it
 * consumes extra rand() values and shifts the frosted-noise stream — this is
 * now an intentional per-seed behavior change once causticAmount is
 * seed-randomized to a nonzero value (previously it was suppressed at 0 for
 * every seed, a bug; pgen#3592).
 */
const paramDefs: ParamDef[] = [
  // pgen#2190 flow-a: key contains 'count' → heuristic 'structural' (re-seeds shapes).
  { type: 'slider', key: 'shapeCount', label: 'Shape Count', min: 3, max: 15, step: 1, defaultValue: 7 },
  { type: 'slider', key: 'opacity', label: 'Opacity', min: 0.05, max: 0.4, step: 0.05, defaultValue: 0.15 },
  // pgen#2190 flow-a: integer COUNT of blur passes (rebuilds the render stack); key
  // 'blurLayers' has no STRUCTURAL_KEY_SUBSTRINGS needle (heuristic → 'stepped').
  // Pin 'structural' for consistency with the other count-without-needle params.
  { type: 'slider', key: 'blurLayers', label: 'Blur Layers', min: 1, max: 5, step: 1, defaultValue: 3, modulationProfile: 'structural' },
  // Caustic params — only active when causticAmount > 0 (default: 0 = static look)
  { type: 'slider', key: 'causticScale', label: 'Caustic Scale', min: 0.002, max: 0.02, step: 0.001, defaultValue: 0.008 },
  // pgen#2190 flow-a: continuous caustic-intensity magnitude with integer step 2 →
  // heuristic 'stepped'. Left at the heuristic per task rule 3; flagged as a
  // continuous-but-stepped param that pgen#2191/pgen#2193 may choose to smooth.
  { type: 'slider', key: 'causticAmount', label: 'Caustic Amount', min: 0, max: 40, step: 2, defaultValue: 0 },
  // Motion coordinate sliders (modulatable, neutral 0)
  { type: 'slider', key: 'noiseOffsetX', label: 'Noise Offset X', min: -6, max: 6, step: 0.5, defaultValue: 0 },
  { type: 'slider', key: 'noiseOffsetY', label: 'Noise Offset Y', min: -6, max: 6, step: 0.5, defaultValue: 0 },
  // Pattern Granularity Refactor (pgen#2096): B-type per-pattern granularity control
  // (former global "zoom" knob) via M1. zoom touched BOTH causticScale (*zoom)
  // and baseSize (/zoom), so a dedicated slider is used. Seed-randomizes like any
  // slider (pgen#3474) — draws one value; the M1 `granularity` flag now marks only the
  // zoom-knob identity (render-path oversample compensation). pgen#2190 flow-a:
  // deliberately NOT modulatable — granularity modulation forces full CPU regen
  // per frame (no GPU fast-path); pattern does not opt in.
  granularityParam(),
  // Frosted noise strength in 0..255 colour units. Default 15 = FROSTED_NOISE_AMOUNT.
  // seedRandomize:false — PRNG-neutral. GPU: mirrored as u_noiseAmount below.
  { type: 'slider', key: 'frostAmount', label: 'Frost Amount', min: 0, max: 40, step: 1, defaultValue: FROSTED_NOISE_AMOUNT, advanced: true },
  // Shape base size as fraction of min canvas dimension. Default 0.3 = hardcoded value.
  // GPU: mirrored into u_baseSize via buildUniforms. seedRandomize:false.
  { type: 'slider', key: 'shapeSizeFrac', label: 'Shape Size', min: 0.1, max: 0.7, step: 0.05, defaultValue: 0.3, advanced: true },
  // Blur spread per layer in pixels. Default 3 = hardcoded value.
  // GPU: mirrored into haloWidth = blurSpread * blurLayers. seedRandomize:false.
  { type: 'slider', key: 'blurSpread', label: 'Blur Spread', min: 1, max: 8, step: 0.5, defaultValue: 3, advanced: true },
];

/**
 * Default modulation preset reproducing the legacy `glass-drift` motion
 * (pgen#2054, spec §9 row 4). The old drift injected
 * `(cos 2πτ, sin 2πτ) · timeRadius` (timeRadius default 1.2) into caustic noise.
 *
 * PHASE-PAIR (locked, matches Wave 4 template):
 *   - noiseOffsetX = cos(2πτ)·1.2  →  sine LFO, phase 0.25
 *   - noiseOffsetY = sin(2πτ)·1.2  →  sine LFO, phase 0
 */
const DRIFT_DEPTH = 1.2; // legacy timeRadius default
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
 * Glass — glassmorphism-inspired pattern with layered translucent shapes.
 *
 * Unified from the former static `glass` + animated `glass-drift`
 * (pgen#2054, batch 1). The static look is unchanged when causticAmount=0;
 * the drift motion now lives in two modulatable offset sliders driven by
 * `defaultModulations`, and causticAmount/causticScale activate the caustic.
 */
// scheme-mode: semantic — bg + frosted shard colors from fg pool
export const glass: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Glass',
  description: 'Glassmorphism-inspired translucent layered shapes with frosted effect',
  paramDefs,
  defaultModulations,
  // Kept as a legacy hint so chooseRenderPath still routes the unified pattern
  // to GPU during the transition (spec §9 AnimatableMeta note).
  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },
  // perf score inherited from the former glass-drift twin (C2 audit).
  perfScore: {
    reference: { isolated_p75_ms: 0.2, composite_4_p75_ms: 0.5 },
    tier: 'low',
  },

  /**
   * GPU acceleration module. The offset uniforms (`u_noiseOffsetX` /
   * `u_noiseOffsetY`) are the already-modulated per-frame values.
   * The shader contains NO time math.
   */
  gpu: {
    loadFragSource: () => import('./glass.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      // We deliberately do NOT call `randomizeDefaults` here — the dispatcher
      // supplies `rand: () => 0`. See DELTA #6 in glass.frag.
      // Granularity replaces the former global zoom (default 1 ⇒ byte-identical).
      const granularity = getParam(options, paramDefs, 'granularity');
      const shapeCount = getParam(options, paramDefs, 'shapeCount');
      const opacity = getParam(options, paramDefs, 'opacity');
      const blurLayers = getParam(options, paramDefs, 'blurLayers');
      const baseCausticScale = getParam(options, paramDefs, 'causticScale');
      const causticScale = baseCausticScale * granularity;
      const causticAmount = getParam(options, paramDefs, 'causticAmount');
      // Already-modulated offsets (resolveModulatedParams ran host-side).
      const noiseOffsetX = getParam(options, paramDefs, 'noiseOffsetX');
      const noiseOffsetY = getParam(options, paramDefs, 'noiseOffsetY');
      const frostAmount = getParam(options, paramDefs, 'frostAmount');
      const shapeSizeFrac = getParam(options, paramDefs, 'shapeSizeFrac');
      const blurSpread = getParam(options, paramDefs, 'blurSpread');

      const minDim = Math.min(options.width, options.height);
      const baseSize = (minDim * shapeSizeFrac) / granularity;

      return {
        u_shapeCount: shapeCount,
        u_opacity: opacity,
        u_blurLayers: blurLayers,
        u_blurSpread: blurSpread,
        u_causticScale: causticScale,
        u_baseCausticScale: baseCausticScale, // pre-granularity scale, center anchor
        u_causticAmount: causticAmount,
        u_noiseOffsetX: noiseOffsetX,
        u_noiseOffsetY: noiseOffsetY,
        u_baseSize: baseSize,
        u_noiseAmount: frostAmount,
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

    // Granularity replaces the former global zoom (default 1 ⇒ byte-identical).
    const granularity = getParam(options, paramDefs, 'granularity');
    const shapeCount = getParam(options, paramDefs, 'shapeCount');
    const opacity = getParam(options, paramDefs, 'opacity');
    const blurLayers = getParam(options, paramDefs, 'blurLayers');
    const baseCausticScale = getParam(options, paramDefs, 'causticScale');
    const causticScale = baseCausticScale * granularity;
    const causticAmount = getParam(options, paramDefs, 'causticAmount');
    // Offset coords for caustic shimmer. Default 0.
    const noiseOffsetX = getParam(options, paramDefs, 'noiseOffsetX');
    const noiseOffsetY = getParam(options, paramDefs, 'noiseOffsetY');
    // Granularity Root Point: anchor the caustic noise sample scale about the
    // canvas center (identity when granularity=1, where causticScale ==
    // baseCausticScale). Mirrors the GPU idiom in glass.frag.
    const ccx = width / 2;
    const ccy = height / 2;
    const frostAmount = getParam(options, paramDefs, 'frostAmount');
    const shapeSizeFrac = getParam(options, paramDefs, 'shapeSizeFrac');
    const blurSpread = getParam(options, paramDefs, 'blurSpread');

    const palette = colorScheme.palette;
    const bg = getRole(colorScheme, 'bg');
    const fgColors = shuffleArray(palette.slice(1), rand);

    // Base gradient background
    const bgRgb = hexToRgb(bg);
    const fgRgb = hexToRgb(fgColors.length > 0 ? fgColors[0] : bg);
    const grad = ctx.createLinearGradient(0, 0, width, height);
    grad.addColorStop(0, `rgb(${bgRgb[0]},${bgRgb[1]},${bgRgb[2]})`);
    grad.addColorStop(1, `rgb(${fgRgb[0]},${fgRgb[1]},${fgRgb[2]})`);
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, width, height);

    // Draw translucent rounded rectangles
    const minDim = Math.min(width, height);
    const baseSize = (minDim * shapeSizeFrac) / granularity;

    for (let i = 0; i < shapeCount; i++) {
      const color = fgColors.length > 0 ? fgColors[i % fgColors.length] : bg;
      const [r, g, b] = hexToRgb(color);

      const rectW = baseSize * (0.5 + rand() * 1.5);
      const rectH = baseSize * (0.5 + rand() * 1.5);
      const x = rand() * (width - rectW * 0.5) - rectW * 0.25;
      const y = rand() * (height - rectH * 0.5) - rectH * 0.25;
      const cornerRadius = Math.min(rectW, rectH) * (0.1 + rand() * 0.2);

      for (let layer = 0; layer < blurLayers; layer++) {
        const layerExpand = layer * blurSpread;
        const layerOpacity = opacity / (layer + 1);

        ctx.fillStyle = `rgba(${r},${g},${b},${layerOpacity})`;
        ctx.beginPath();
        ctx.roundRect(
          x - layerExpand,
          y - layerExpand,
          rectW + layerExpand * 2,
          rectH + layerExpand * 2,
          cornerRadius + layerExpand,
        );
        ctx.fill();
      }

      ctx.fillStyle = `rgba(${r},${g},${b},${opacity * 1.5})`;
      ctx.beginPath();
      ctx.roundRect(x, y, rectW, rectH, cornerRadius);
      ctx.fill();

      const highlightGrad = ctx.createLinearGradient(x, y, x, y + rectH * 0.3);
      highlightGrad.addColorStop(0, `rgba(255,255,255,${opacity * 0.8})`);
      highlightGrad.addColorStop(1, 'rgba(255,255,255,0)');
      ctx.fillStyle = highlightGrad;
      ctx.beginPath();
      ctx.roundRect(x, y, rectW, rectH, cornerRadius);
      ctx.fill();
    }

    // CRITICAL: Only create causticNoise when causticAmount > 0.
    // The original static `glass.ts` never called `createNoise2D(rand)`, so
    // calling it unconditionally would consume extra rand() values and shift the
    // frosted-noise rand stream, breaking the byte-stable static guarantee.
    // When causticAmount is 0 (the default), we skip causticNoise entirely.
    const causticNoise = causticAmount > 0 ? createNoise2D(rand) : null;

    // Combined frosted noise + optional animated caustic shimmer.
    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;
    const noiseAmount = frostAmount;
    const step = Math.max(1, Math.round(minDim / 1200));

    for (let py = 0; py < height; py += step) {
      for (let px = 0; px < width; px += step) {
        const frosted = (rand() - 0.5) * noiseAmount;
        const caustic = causticNoise !== null
          ? causticNoise(
              (px - ccx) * causticScale + ccx * baseCausticScale + noiseOffsetX,
              (py - ccy) * causticScale + ccy * baseCausticScale + noiseOffsetY,
            ) * causticAmount
          : 0;
        const delta = frosted + caustic;
        for (let dy = 0; dy < step && py + dy < height; dy++) {
          for (let dx = 0; dx < step && px + dx < width; dx++) {
            const idx = ((py + dy) * width + (px + dx)) * 4;
            data[idx] = Math.max(0, Math.min(255, data[idx] + delta));
            data[idx + 1] = Math.max(0, Math.min(255, data[idx + 1] + delta));
            data[idx + 2] = Math.max(0, Math.min(255, data[idx + 2] + delta));
          }
        }
      }
    }

    ctx.putImageData(imageData, 0, 0);
  },
};
