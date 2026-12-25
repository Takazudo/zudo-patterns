/**
 * ripple-bloom-dots.ts — animated GLSL pattern: ripple-wave dots
 *
 * Dots & Spots family, animated. A grid of dots whose brightness is driven by
 * concentric ripple waves radiating out from the canvas center: brightness =
 * smooth pulse of (distance-from-center − wavePhase). As the host advances
 * `wavePhase`, rings of lit dots bloom outward like raindrop ripples. Motion is
 * host-resolved (NO time math in the shader).
 *
 * CPU/GPU parity is BIT-STRUCTURAL: both paths place dots on a regular lattice
 * and evaluate the same ring pulse, so static output (wavePhase=0) matches the
 * GPU u_modActive==0.0 branch in appearance.
 *
 * Contract: docs/animated-glsl-pattern-authoring.md
 */
import type {
  ParamDef,
  ParamModulation,
  PatternGenerator,
  PatternOptions,
} from '@takazudo/zudo-patterns-sdk';
import { getParam, hexToRgb, paletteAt } from '@takazudo/zudo-patterns-sdk';
import { granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const PATTERN_NAME = 'ripple-bloom-dots';
const TWO_PI = Math.PI * 2;
const PALETTE_SIZE = 8;

// Base dots-per-shorter-axis of the lattice. Granularity scales this so higher
// granularity packs more, smaller dots.
const BASE_GRID_DIM = 12;

const paramDefs: ParamDef[] = [
  // Dot radius as a fraction of the lattice cell. Larger → fatter dots.
  {
    type: 'slider',
    key: 'dotRadius',
    label: 'Dot Radius',
    min: 0.1,
    max: 0.5,
    step: 0.01,
    defaultValue: 0.3,
  },
  // Spatial frequency of the ripple rings (rings per unit center distance).
  {
    type: 'slider',
    key: 'ringFrequency',
    label: 'Ring Frequency',
    min: 2,
    max: 16,
    step: 0.5,
    defaultValue: 7,
  },
  // How sharply a ring lights its dots (higher = thinner bright bands).
  {
    type: 'slider',
    key: 'ringSharpness',
    label: 'Ring Sharpness',
    min: 1,
    max: 8,
    step: 0.5,
    defaultValue: 3,
  },
  // ── Motion carrier ──────────────────────────────────────────────────────────
  // Radial phase offset added to each dot's center distance. Host pre-resolves
  // modulation; NO time math in the shader. Default MUST be 0 (static output).
  {
    type: 'slider',
    key: 'wavePhase',
    label: 'Wave Phase',
    min: -TWO_PI,
    max: TWO_PI,
    step: 0.01,
    defaultValue: 0,
  },
  granularityParam(),
];

/**
 * Sawtooth LFO at rate=1, depth=2π ramps wavePhase across one full ring period
 * per 4s loop, producing a continuous outward bloom. The sawtooth wraps at the
 * ring boundary so the field returns to its start at the loop end (loopable).
 */
const defaultModulations: Record<string, ParamModulation> = {
  wavePhase: {
    paramKey: 'wavePhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [TWO_PI],
  },
};

// scheme-mode: semantic — dark bg + fg dots lit by outward ripple rings
export const rippleBloomDots: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Ripple Bloom Dots',
  description: 'A dot grid lit by concentric ripple rings blooming from the center',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  // Tier 'medium': per-pixel single nearest-dot lattice lookup + ring pulse.
  perfScore: {
    reference: { isolated_p75_ms: 2.5, composite_4_p75_ms: 6.0 },
    tier: 'medium',
  },

  gpu: {
    loadFragSource: () => import('./ripple-bloom-dots.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const dotRadius = getParam(options, paramDefs, 'dotRadius');
      const ringFrequency = getParam(options, paramDefs, 'ringFrequency');
      const ringSharpness = getParam(options, paramDefs, 'ringSharpness');
      const wavePhase = getParam(options, paramDefs, 'wavePhase');

      return {
        u_gridDim: Math.max(1, Math.round(BASE_GRID_DIM * granularity)),
        u_dotRadius: dotRadius,
        u_ringFrequency: ringFrequency,
        u_ringSharpness: ringSharpness,
        u_wavePhase: wavePhase,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const gridDim = Math.max(1, Math.round(BASE_GRID_DIM * granularity));
    const dotRadius = getParam(options, paramDefs, 'dotRadius');
    const ringFrequency = getParam(options, paramDefs, 'ringFrequency');
    const ringSharpness = getParam(options, paramDefs, 'ringSharpness');
    const wavePhase = getParam(options, paramDefs, 'wavePhase');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }
    const [bgR, bgG, bgB] = colors[0];

    const minDim = Math.min(width, height);
    const cell = minDim / gridDim;
    const dotPx = dotRadius * cell;
    const invDot = 1 / dotPx;
    const cx = width / 2;
    const cy = height / 2;
    // Normalize center distance by minDim so ring frequency is resolution-stable.
    const invMin = 1 / minDim;

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        // Nearest lattice center for this pixel.
        const cellX = Math.floor(x / cell) + 0.5;
        const cellY = Math.floor(y / cell) + 0.5;
        const dotX = cellX * cell;
        const dotY = cellY * cell;
        const dx = x - dotX;
        const dy = y - dotY;
        const dist = Math.sqrt(dx * dx + dy * dy) * invDot;

        let r = bgR;
        let g = bgG;
        let b = bgB;
        if (dist < 1) {
          // Ring pulse evaluated at the dot center distance from canvas center.
          const ddx = dotX - cx;
          const ddy = dotY - cy;
          const centerDist = Math.sqrt(ddx * ddx + ddy * ddy) * invMin;
          const ringArg = centerDist * ringFrequency - wavePhase / TWO_PI;
          const tri = Math.abs(((ringArg % 1) + 1) % 1 - 0.5) * 2; // 0..1 sawtooth-to-triangle
          const pulse = Math.pow(Math.max(0, 1 - tri), ringSharpness);
          // Dot color from its lattice cell index.
          const ci = 1 + (((Math.floor(cellX) * 7 + Math.floor(cellY) * 13) % (PALETTE_SIZE - 1)) + (PALETTE_SIZE - 1)) % (PALETTE_SIZE - 1);
          const [fr, fg2, fb] = colors[ci];
          const disc = 1 - dist * dist;
          const lit = disc * pulse;
          r = bgR + (fr - bgR) * lit;
          g = bgG + (fg2 - bgG) * lit;
          b = bgB + (fb - bgB) * lit;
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
