/**
 * scallop-fan-shimmer-pulse — fish-scale scallop fan with a shimmer pulse (animated)
 *
 * Basics Wave 1, batch basic-148 (waves-scallops), epic pgen#2934.
 *
 * Offset rows of overlapping circular scallops (classic fish-scale / fan).
 * Each scallop cell is colored from the palette by its integer cell coords; a
 * travelling brightness shimmer ripples across the fans, driven by the
 * host-resolved `shimmerPhase` param (default 0). The shimmer is hard-bucketed
 * into discrete levels so CPU generate() byte-matches the GPU u_modActive==0.0
 * branch. No time math in the shader.
 *
 * Contract: docs/animated-glsl-pattern-authoring.md
 */
import type {
  ParamDef,
  ParamModulation,
  PatternGenerator,
  PatternOptions,
} from '@takazudo/zudo-patterns-sdk';
import { getParam, paletteAt, hexToRgb } from '@takazudo/zudo-patterns-sdk';
import { granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const PATTERN_NAME = 'scallop-fan-shimmer-pulse';
const PALETTE_SIZE = 8;

// Base scallop radius in pixels at granularity=1. granularity divides this.
const BASE_RADIUS = 46;

const paramDefs: ParamDef[] = [
  // Motion carrier — shimmer phase (radians); host-resolved, default 0.
  {
    type: 'slider',
    key: 'shimmerPhase',
    label: 'Shimmer Phase',
    min: -6.2832,
    max: 6.2832,
    step: 0.01,
    defaultValue: 0,
  },
  // Structural — shimmer spatial frequency (radians per pixel along the fan).
  {
    type: 'slider',
    key: 'shimmerFreq',
    label: 'Shimmer Freq',
    min: 0.002,
    max: 0.05,
    step: 0.001,
    defaultValue: 0.016,
  },
  // Structural — discrete shimmer brightness levels.
  {
    type: 'slider',
    key: 'shimmerLevels',
    label: 'Shimmer Levels',
    min: 2,
    max: 10,
    step: 1,
    defaultValue: 6,
  },
  // Structural — fraction of the cell the scallop disc fills (overlap amount).
  {
    type: 'slider',
    key: 'fillRatio',
    label: 'Fill Ratio',
    min: 0.6,
    max: 1.2,
    step: 0.01,
    defaultValue: 1,
  },
  granularityParam(),
];

/** Sine LFO over [-2π,2π] per 4s loop sweeps the shimmer back and forth. */
const defaultModulations: Record<string, ParamModulation> = {
  shimmerPhase: {
    paramKey: 'shimmerPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sine', rate: 1, phase: 0 }],
    depths: [2 * Math.PI],
  },
};

// scheme-mode: indexed — scallops pick palette[1..7]; bg = palette[0]
export const scallopFanShimmerPulse: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Scallop Fan Shimmer Pulse',
  description: 'Fish-scale scallop fan with a travelling brightness shimmer',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Tier 'low': fixed two-row scallop test + one cosine per pixel, no loops/fbm.
  perfScore: {
    reference: { isolated_p75_ms: 0.9, composite_4_p75_ms: 1.7 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./scallop-fan-shimmer-pulse.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const shimmerPhase = getParam(options, paramDefs, 'shimmerPhase');
      const shimmerFreq = getParam(options, paramDefs, 'shimmerFreq');
      const shimmerLevels = getParam(options, paramDefs, 'shimmerLevels');
      const fillRatio = getParam(options, paramDefs, 'fillRatio');

      return {
        u_radius: BASE_RADIUS / granularity, // granularity folded here
        u_shimmerPhase: shimmerPhase,
        u_shimmerFreq: shimmerFreq,
        u_shimmerLevels: shimmerLevels,
        u_fillRatio: fillRatio,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const radius = BASE_RADIUS / granularity;
    const shimmerPhase = getParam(options, paramDefs, 'shimmerPhase');
    const shimmerFreq = getParam(options, paramDefs, 'shimmerFreq');
    const shimmerLevels = getParam(options, paramDefs, 'shimmerLevels');
    const fillRatio = getParam(options, paramDefs, 'fillRatio');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }
    const bg = colors[0];

    // Row pitch = radius (rows overlap by half-disc), column pitch = 2*radius.
    const rowH = radius;
    const colW = radius * 2;

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        // Scan the two nearest rows; the scallop a pixel belongs to is the one
        // whose center is nearest (and within fill radius). Rows alternate a
        // half-column horizontal offset → fish-scale stagger.
        let bestIdx = 0; // 0 = background
        let bestCx = 0;
        let bestCy = 0;
        let bestD = Infinity;
        for (let dr = 0; dr <= 1; dr++) {
          const row = Math.floor(y / rowH) - dr;
          const cy = row * rowH;
          const parity = row - Math.floor(row / 2) * 2; // floored mod 2 ∈ {0,1}
          const xOff = parity === 0 ? 0 : radius;
          const col = Math.floor((x - xOff) / colW + 0.5);
          const cx = col * colW + xOff;
          const dx = x - cx;
          const dy = y - cy;
          const d = dx * dx + dy * dy;
          if (d < bestD) {
            bestD = d;
            bestCx = cx;
            bestCy = cy;
            // Cell-stable palette index 1..7 from integer cell coords.
            const ci = col;
            const ri = row;
            bestIdx = ((((ri * 5 + ci * 3) % 7) + 7) % 7) + 1;
          }
        }

        const dist = Math.sqrt(bestD);
        let r: number;
        let g: number;
        let b: number;
        if (dist <= radius * fillRatio) {
          // Travelling shimmer phase at the scallop center.
          const proj = bestCx * 0.6 + bestCy * 0.8;
          const waveRaw = 0.5 + 0.5 * Math.cos(proj * shimmerFreq - shimmerPhase);
          const level = Math.min(shimmerLevels - 1, Math.floor(waveRaw * shimmerLevels));
          const bright = (level + 1) / shimmerLevels;
          const [fr, fg, fb] = colors[bestIdx];
          r = Math.round(fr * bright + bg[0] * (1 - bright));
          g = Math.round(fg * bright + bg[1] * (1 - bright));
          b = Math.round(fb * bright + bg[2] * (1 - bright));
        } else {
          r = bg[0];
          g = bg[1];
          b = bg[2];
        }

        const idx = (y * width + x) * 4;
        data[idx] = r;
        data[idx + 1] = g;
        data[idx + 2] = b;
        data[idx + 3] = 255;
      }
    }

    ctx.putImageData(imageData, 0, 0);
  },
};
