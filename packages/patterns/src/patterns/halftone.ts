import type {
  ParamDef,
  ParamModulation,
  PatternGenerator,
  PatternOptions,
} from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { hexToRgb } from '@takazudo/zudo-patterns-sdk';
import { getStaticParamKeys, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { hashString } from '@takazudo/zudo-patterns-sdk';
import { setupPatternColors, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';
import { hash11, hash22 } from '@takazudo/zudo-patterns-sdk/gpu-parity';
import { fbm2D } from '@takazudo/zudo-patterns-sdk/gpu-parity';

const PATTERN_NAME = 'halftone';

/**
 * Deterministic pulse speed for the GPU path.
 * Kept using old key for backward compat.
 */
const GPU_PULSE_SPEED = 1 + (hashString('halftone-pulse' + 'speed') % 3);

/**
 * Param Modulation unification (pgen#2055 batch 2).
 *
 * `paramDefs` carries the original three static params (dotSpacing, channelCount,
 * noiseOctaves) PLUS two new params that were previously in halftone-pulse:
 *   - `pulseAmplitude` (slider, static — amplitude of the pulse; NOT modulatable)
 *   - `pulseSpatialFreq` (slider, static — stays static per spec §9)
 * And ONE new `modulatable` motion-coordinate slider:
 *   - `pulsePhase` (slider, modulatable — the pulse displacement, neutral = 0)
 *
 * Render formula at neutral `pulsePhase=0`:
 *   dotRadius = baseDotRadius  (no pulse modulation)
 *
 * Render formula when modulated:
 *   dotRadius = baseDotRadius * (1 + pulsePhase)
 *
 * The default preset drives pulsePhase with a sine LFO (rate=GPU_PULSE_SPEED,
 * depth=pulseAmplitude=0.5), so dotRadius oscillates between
 *   baseDotRadius * (1 - 0.5) = 0.5 * baseDotRadius
 * and
 *   baseDotRadius * (1 + 0.5) = 1.5 * baseDotRadius
 *
 * NOTE: The old halftone-pulse had a SPATIAL radial wave formula:
 *   pulse = sin(dist * pulseSpatialFreq - globalPhase * pulseSpeed)
 * which modulated each dot's radius differently based on its distance from center.
 * The new unified formulation replaces this with a GLOBAL amplitude modulation
 * (`pulsePhase` drives all dots uniformly). The `pulseSpatialFreq` and `pulseSpeed`
 * sliders are retained but `pulseSpatialFreq` is only meaningful when `pulsePhase`
 * encodes a spatial component (e.g., manually set to a fixed non-zero value to get
 * static rings); for the default sine LFO preset it has no effect.
 *
 * This is a deliberate simplification per spec §9: "rendered quantity = base*(1 + pulseOffset)".
 * The default-preset animation is a global breathing pulse rather than a traveling
 * radial wave. Byte-stable static (a) and preset==manual-injection parity (b) hold exactly.
 */
const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'dotSpacing', label: 'Dot Spacing', min: 3, max: 20, step: 1, defaultValue: 11 },
  { type: 'select', key: 'channelCount', label: 'Channel Count', options: [{ value: 2, label: '2 channels' }, { value: 3, label: '3 channels' }], defaultValue: 2 },
  { type: 'slider', key: 'noiseOctaves', label: 'Noise Octaves', min: 1, max: 6, step: 1, defaultValue: 3 },
  { type: 'slider', key: 'pulseAmplitude', label: 'Pulse Amplitude', min: 0.1, max: 0.9, step: 0.05, defaultValue: 0.5 },
  { type: 'slider', key: 'pulseSpatialFreq', label: 'Pulse Spatial Frequency', min: 0.005, max: 0.04, step: 0.005, defaultValue: 0.015 },
  {
    type: 'slider',
    key: 'pulsePhase',
    label: 'Pulse Phase',
    min: -1,
    max: 1,
    step: 0.001,
    defaultValue: 0,
  },
  // Pattern Granularity Refactor (pgen#2097, B-lin). Replaces the former global
  // `options.zoom` granularity knob. Seed-randomizes like any slider (pgen#3474) —
  // draws one value; the `granularity: true` flag now marks only the zoom-knob
  // identity (render-path oversample compensation), not a randomization exclusion.
  // Modulatable as the documented 'granularity' special case (Epic pgen#2185 carve-
  // out; EXPENSIVE — full CPU regen per frame).
  granularityParam(),
  // Max dot radius as fraction of dot spacing. Default 0.45 = hardcoded value.
  // GPU: mirrored as u_maxDotRadius = dotSpacing * dotRadiusFrac in buildUniforms.
  // seedRandomize:false — PRNG-neutral; CONVENTION 1 byte-stability preserved.
  { type: 'slider', key: 'dotRadiusFrac', label: 'Dot Radius', min: 0.2, max: 0.7, step: 0.01, defaultValue: 0.45, advanced: true },
  // Channel ink opacity. Default 0.6 = hardcoded value in rgba fill.
  // GPU: mirrored as dotAlpha in halftone.frag. seedRandomize:false.
  { type: 'slider', key: 'inkOpacity', label: 'Ink Opacity', min: 0.1, max: 1, step: 0.05, defaultValue: 0.6, advanced: true },
];

/**
 * Default modulation preset reproducing the legacy `halftone-pulse` motion (pgen#2055).
 *
 * The old drift: `globalPhase = 2π * timeSec / DURATION_SEC`, driving a radial
 * pulse `sin(dist*k - globalPhase*pulseSpeed)` on each dot's radius.
 *
 * The new formulation: pulsePhase drives a global amplitude modulation
 * `dotRadius = baseDotRadius * (1 + pulsePhase)`. The sine LFO at rate=GPU_PULSE_SPEED
 * and depth=pulseAmplitude=0.5 makes pulsePhase oscillate between -0.5 and +0.5,
 * giving the same amplitude range as the old pulse (which scaled by
 * `pulseAmplitude * sin(...) ∈ [-0.5, +0.5]`).
 *
 * The default preset rate=GPU_PULSE_SPEED (hash-derived 1–3) preserves the loop
 * period guarantee: integer cycles-per-loop → seamless.
 */
const PULSE_AMPLITUDE_DEFAULT = 0.5; // matches legacy pulseAmplitude default
const defaultModulations: Record<string, ParamModulation> = {
  pulsePhase: {
    paramKey: 'pulsePhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sine', rate: GPU_PULSE_SPEED, phase: 0 }],
    depths: [PULSE_AMPLITUDE_DEFAULT],
  },
};

const MAX_CHANNELS = 3;
const NOISE_OFFSET_RANGE = 64;

/**
 * Resolved dot spacing at or below which BOTH lanes leave their normal path and
 * evaluate {@link dotPixelCoverage} per pixel instead (pgen#5718).
 *
 * In the mac-gpu-b fixture the 0.48px-radius arcs have rasterizer-dependent
 * coverage: node-canvas/Cairo and Chromium/Skia disagree on foreground coverage
 * (0.178 vs 0.011) and edge density (0.039 vs 0.0019). Sharing the coverage rule
 * removes the need for the retired shader's hand-fitted `DENSE_ENERGY_GAIN`.
 *
 * Must stay in sync with `DENSE_DOT_SPACING_PX` in halftone.frag.
 */
export const DENSE_DOT_SPACING_PX = 1.1;

/**
 * Radius of a disk with the same area as one backing pixel (`1 / sqrt(PI)`).
 * Modelling the pixel footprint as a disk rather than a square keeps
 * {@link dotPixelCoverage} isotropic and closed-form in both GLSL and TS while
 * integrating to exactly `PI * radius^2` over the plane, so the kernel is
 * energy-exact instead of needing a hand-fitted gain. (The dense render then
 * samples it at one cell per pixel, which does truncate that energy — see
 * {@link renderDenseHalftone}.)
 */
const PIXEL_DISK_RADIUS = 1 / Math.sqrt(Math.PI);

/**
 * Fraction of one backing pixel covered by a dot of `radius` whose centre sits
 * `dist` away from the pixel centre — the circle/circle intersection area.
 *
 * Derivative-free on purpose: it reads no `fwidth`, so the coverage rule does
 * not vary with devicePixelRatio. The GLSL twin lives in halftone.frag; keep the
 * formulas in sync, allowing for CPU/GPU floating-point precision differences.
 */
export function dotPixelCoverage(dist: number, radius: number): number {
  const R = PIXEL_DISK_RADIUS;
  if (radius <= 0 || dist >= radius + R) return 0;
  if (dist <= Math.abs(R - radius)) {
    const inner = Math.min(radius, R);
    return Math.PI * inner * inner;
  }
  const d2 = dist * dist;
  const r2 = radius * radius;
  const bigR2 = R * R;
  const clampAcos = (value: number): number => Math.acos(Math.min(1, Math.max(-1, value)));
  const lens = r2 * clampAcos((d2 + r2 - bigR2) / (2 * dist * radius))
    + bigR2 * clampAcos((d2 + bigR2 - r2) / (2 * dist * R))
    - 0.5 * Math.sqrt(Math.max(
      0,
      (-dist + radius + R) * (dist + radius - R) * (dist - radius + R) * (dist + radius + R),
    ));
  return Math.max(0, lens);
}

interface HalftoneParityGeometry {
  readonly channelAngles: [number, number, number];
  readonly noiseOffset: [number, number];
}

/**
 * Resolve the seed-like geometry shared by Canvas2D and GLSL.
 *
 * GPU dispatchers intentionally give buildUniforms() a zero-valued PRNG and
 * do not expose the slug. Deriving from the resolved structural params keeps
 * both lanes deterministic for a seeded composition without introducing
 * transport-only params. hash11/hash22 are the audited CPU mirrors of the GLSL
 * helpers, so angles, per-channel jitter, and the value-noise field origin all
 * come from one parity-safe source.
 *
 * This deliberately changes the pre-1.0 Canvas2D image: the old CPU path used
 * a simplex permutation plus late PRNG draws, while the GPU used a fixed angle
 * and an unrelated u_seed offset. There was no common image to preserve.
 */
function resolveParityGeometry(options: PatternOptions): HalftoneParityGeometry {
  const dotSpacing = getParam(options, paramDefs, 'dotSpacing');
  const channelCount = getParam(options, paramDefs, 'channelCount');
  const noiseOctaves = getParam(options, paramDefs, 'noiseOctaves');
  const paritySeed = Math.fround(
    hashString(`${PATTERN_NAME}:${dotSpacing}:${channelCount}:${noiseOctaves}`)
      / 0x1_0000_0000,
  );
  const baseAngle = Math.fround(hash11(paritySeed) * Math.PI);
  const channelAngles = Array.from({ length: MAX_CHANNELS }, (_, channel) => {
    const jitter = Math.fround(
      (hash11(Math.fround(paritySeed + channel + 1)) - 0.5) * 0.1,
    );
    return Math.fround(baseAngle + (channel * Math.PI) / (channelCount * 2.5) + jitter);
  }) as [number, number, number];
  const [offsetX, offsetY] = hash22(paritySeed, 17);
  return {
    channelAngles,
    noiseOffset: [
      Math.fround(offsetX * NOISE_OFFSET_RANGE),
      Math.fround(offsetY * NOISE_OFFSET_RANGE),
    ],
  };
}

/**
 * Shared lattice resolution for both CPU and GPU lanes (pgen#5892).
 *
 * `generate()` and `gpu.buildUniforms` both derive `u_dotSpacing`,
 * `u_maxDotRadius` and `u_noiseScale` from this single helper so the two
 * lanes can never resolve a different lattice from the same params. There is
 * no canvas-size-based density cap: the lattice is a pure function of
 * `dotSpacing`, `granularity` and `dotRadiusFrac`, independent of `width`/
 * `height`.
 */
export function resolveHalftoneLattice(
  options: PatternOptions,
): { dotSpacing: number; maxDotRadius: number; noiseScale: number } {
  const granularity = getParam(options, paramDefs, 'granularity');
  const dotSpacing = getParam(options, paramDefs, 'dotSpacing') / granularity;
  const dotRadiusFrac = getParam(options, paramDefs, 'dotRadiusFrac');
  const maxDotRadius = dotSpacing * dotRadiusFrac;
  const noiseScale = 0.004 * granularity;
  return { dotSpacing, maxDotRadius, noiseScale };
}

interface HalftoneField {
  readonly width: number;
  readonly height: number;
  readonly dotSpacing: number;
  readonly maxDotRadius: number;
  readonly noiseScale: number;
  readonly noiseOffset: readonly [number, number];
  readonly noiseNormalizer: number;
  readonly noiseOctaves: number;
  readonly pulsePhase: number;
}

/** Dot radius at a lattice node's canvas position. Shared by both CPU paths. */
function dotRadiusAtNode(field: HalftoneField, canvasX: number, canvasY: number): number {
  const sampleX = Math.fround(Math.fround(canvasX * field.noiseScale) + field.noiseOffset[0]);
  const sampleY = Math.fround(Math.fround(canvasY * field.noiseScale) + field.noiseOffset[1]);
  const brightness = Math.fround(
    fbm2D(sampleX, sampleY, field.noiseOctaves) / field.noiseNormalizer,
  );
  return Math.max(0, field.maxDotRadius * brightness * (1 + field.pulsePhase));
}

/**
 * Sub-pixel dense path (pgen#5718) — the CPU half of the shared coverage rule.
 *
 * Instead of asking Canvas2D to rasterize arcs narrower than a pixel, every
 * pixel takes {@link dotPixelCoverage} of the dot in its own lattice cell, then
 * composites the channels in order. That is exactly the `u_dotSpacing <=
 * DENSE_DOT_SPACING_PX` branch of halftone.frag, so neither lane depends on how
 * a given browser rasterizes a 0.5px arc.
 *
 * Neighbour contributions are deliberately omitted (Option A in pgen#5716).
 * Summing them cost ~3.25 fBm evaluations per channel per fragment on
 * mac-gpu-b, causing DPR 2 main-thread starvation on SwiftShader. Sampling one
 * node restores the original fBm count, but truncates each dot's coverage at
 * its cell boundary. Both lanes use this approximation; it does not conserve
 * ink. Browser parity and frame cost still need driver-specific verification.
 */
function renderDenseHalftone(
  ctx: CanvasRenderingContext2D,
  field: HalftoneField,
  bg: [number, number, number],
  channels: readonly { color: [number, number, number]; angle: number }[],
  inkOpacity: number,
): void {
  const { width, height, dotSpacing } = field;
  const image = ctx.createImageData(width, height);
  const centerX = width / 2;
  const centerY = height / 2;
  // Hoisted per channel so the pixel loop does no trig.
  const trig = channels.map((channel) => ({
    color: channel.color,
    cosA: Math.cos(channel.angle),
    sinA: Math.sin(channel.angle),
  }));

  for (let y = 0; y < height; y++) {
    const fy = y + 0.5 - centerY;
    for (let x = 0; x < width; x++) {
      const fx = x + 0.5 - centerX;
      let r = bg[0];
      let g = bg[1];
      let b = bg[2];
      for (const channel of trig) {
        const { cosA, sinA } = channel;
        const localX = fx * cosA + fy * sinA;
        const localY = -fx * sinA + fy * cosA;
        // Half-way ties go toward +infinity, matching the dense GLSL branch.
        const nodeLocalX = Math.round(localX / dotSpacing) * dotSpacing;
        const nodeLocalY = Math.round(localY / dotSpacing) * dotSpacing;
        const canvasX = centerX + nodeLocalX * cosA - nodeLocalY * sinA;
        const canvasY = centerY + nodeLocalX * sinA + nodeLocalY * cosA;
        const dotRadius = dotRadiusAtNode(field, canvasX, canvasY);
        // Same sub-threshold cutoff the arc path and the shader apply.
        if (dotRadius <= 0.3) continue;
        // The channel rotation is orthonormal, so the local-space offset from
        // the node has the same length as the canvas-space one.
        const dx = localX - nodeLocalX;
        const dy = localY - nodeLocalY;
        const coverage = dotPixelCoverage(Math.sqrt(dx * dx + dy * dy), dotRadius);
        if (coverage <= 0) continue;
        const a = (coverage > 1 ? 1 : coverage) * inkOpacity;
        r += (channel.color[0] - r) * a;
        g += (channel.color[1] - g) * a;
        b += (channel.color[2] - b) * a;
      }
      const i = (y * width + x) * 4;
      image.data[i] = Math.round(r);
      image.data[i + 1] = Math.round(g);
      image.data[i + 2] = Math.round(b);
      image.data[i + 3] = 255;
    }
  }
  ctx.putImageData(image, 0, 0);
}

/**
 * CMYK-style halftone dots.
 *
 * Unified from the former static `halftone` + animated `halftone-pulse`
 * (pgen#2055 batch 2). At `pulsePhase=0` (neutral) the pattern is the original
 * static halftone topology. Motion comes from the modulatable pulsePhase param
 * driven by `defaultModulations`. pgen#4742 intentionally changed the pre-1.0
 * static pixels to share channel geometry and value noise with the GPU lane.
 */
// scheme-mode: cyclic — CMYK channel colors from fg pool
export const halftone: PatternGenerator = {
  name: PATTERN_NAME,
  schemeMode: 'cyclic',
  displayName: 'Halftone',
  description: 'A grid of dots that swell and shrink to shade an image, like the printed halftone of a comic book or newspaper',
  paramDefs,
  defaultModulations,
  // Legacy routing hint so chooseRenderPath still routes to GPU.
  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },
  perfScore: {
    reference: { isolated_p75_ms: 0.3, composite_4_p75_ms: 0.4 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./halftone.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      // We deliberately do NOT call `randomizeDefaults` here. See halftone.frag
      // for documented deltas.
      const { dotSpacing, maxDotRadius, noiseScale } = resolveHalftoneLattice(options);
      const inkOpacity = getParam(options, paramDefs, 'inkOpacity');
      const noiseOctaves = getParam(options, paramDefs, 'noiseOctaves');
      const numChannels = getParam(options, paramDefs, 'channelCount');
      const { channelAngles, noiseOffset } = resolveParityGeometry(options);
      // Already-modulated pulsePhase (resolveModulatedParams ran host-side).
      const pulsePhase = getParam(options, paramDefs, 'pulsePhase');

      return {
        u_dotSpacing: dotSpacing,
        u_maxDotRadius: maxDotRadius,
        u_noiseScale: noiseScale,
        u_noiseOctaves: noiseOctaves,
        u_channelAngles: channelAngles,
        u_noiseOffset: noiseOffset,
        u_numChannels: numChannels,
        u_pulsePhase: pulsePhase,
        u_inkOpacity: inkOpacity,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    // Seed-randomize every static (non-motion-offset) key — same rule the
    // viewer's getEffectiveParams/displayParams use, so every surface agrees.
    // `pulsePhase` is excluded automatically (symmetric motion-offset slider,
    // default 0).
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternColors(options);
    // The bg fill is inlined rather than taken from `setupPatternRender` so the
    // shuffle sits in the prologue shape the GPU lane replays
    // (`cyclic-gpu-palette.ts`). `setupPatternRender` is exactly this pair
    // (`_setup.ts`), so the PRNG position and the painted bg are unchanged.
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, width, height);
    // Fixed 7 foreground slots, padded — halftone.frag reads `paletteRGB(ch + 1)`
    // against a hard-capped 8-slot uniform, so the CPU must cycle over the same
    // 7 padded slots rather than over the scheme's true (possibly shorter) length.
    const fg = fgColors.slice(0, 7).map((hex) => hexToRgb(hex) as [number, number, number]);
    while (fg.length < 7) fg.push(fg[fg.length % Math.max(1, fg.length)] ?? [128, 128, 128]);

    // Shared with gpu.buildUniforms via resolveHalftoneLattice (pgen#5892) — no
    // canvas-size-based density cap. A seed-randomized granularity that pushes
    // dots below a few pixels on a large canvas now costs whatever the dense
    // sub-pixel path (below) or a dense arc grid costs; the CPU lane matches
    // the GPU lane's lattice on every canvas size instead of re-spacing itself
    // on large/rectangular ones.
    const { dotSpacing, maxDotRadius, noiseScale } = resolveHalftoneLattice(options);
    const inkOpacity = getParam(options, paramDefs, 'inkOpacity');
    const noiseOctaves = getParam(options, paramDefs, 'noiseOctaves');
    const noiseNormalizer = Math.fround(
      1 - 0.5 ** Math.max(1, Math.min(6, Math.floor(noiseOctaves))),
    );
    const { channelAngles, noiseOffset } = resolveParityGeometry(options);

    // Motion param: read straight from params (default 0). At 0 = no pulse modulation.
    const pulsePhase = getParam(options, paramDefs, 'pulsePhase');

    const numChannels = getParam(options, paramDefs, 'channelCount');
    const channels: { color: [number, number, number]; angle: number }[] = [];
    for (let i = 0; i < numChannels; i++) {
      channels.push({
        color: fg[i % fg.length],
        angle: channelAngles[i]!,
      });
    }

    const field: HalftoneField = {
      width,
      height,
      dotSpacing,
      maxDotRadius,
      noiseScale,
      noiseOffset,
      noiseNormalizer,
      noiseOctaves,
      pulsePhase,
    };

    if (dotSpacing <= DENSE_DOT_SPACING_PX) {
      const bgRgb = hexToRgb(bg) as [number, number, number];
      renderDenseHalftone(ctx, field, bgRgb, channels, inkOpacity);
      return;
    }

    // Arc path only — the dense path above walks pixels, not lattice nodes.
    const diagonal = Math.sqrt(width * width + height * height);
    const gridExtent = Math.ceil(diagonal / dotSpacing) + 2;

    for (const channel of channels) {
      const [cr, cg, cb] = channel.color;
      const cosA = Math.cos(channel.angle);
      const sinA = Math.sin(channel.angle);
      const channelFill = `rgba(${cr},${cg},${cb},${inkOpacity})`;

      for (let gy = -Math.floor(gridExtent / 2); gy <= Math.floor(gridExtent / 2); gy++) {
        for (let gx = -Math.floor(gridExtent / 2); gx <= Math.floor(gridExtent / 2); gx++) {
          const localX = gx * dotSpacing;
          const localY = gy * dotSpacing;
          const canvasX = width / 2 + localX * cosA - localY * sinA;
          const canvasY = height / 2 + localX * sinA + localY * cosA;

          if (canvasX < -maxDotRadius || canvasX > width + maxDotRadius ||
              canvasY < -maxDotRadius || canvasY > height + maxDotRadius) continue;

          // Applies the global pulse modulation. At pulsePhase=0 this is the
          // unmodulated static radius; otherwise baseDotRadius * (1 + pulsePhase)
          // with pulsePhase ∈ [-1, 1], matching generate()'s documented formula.
          const dotRadius = dotRadiusAtNode(field, canvasX, canvasY);

          if (dotRadius > 0.3) {
            ctx.beginPath();
            ctx.arc(canvasX, canvasY, dotRadius, 0, Math.PI * 2);
            ctx.fillStyle = channelFill;
            ctx.fill();
          }
        }
      }
    }
  },
};
