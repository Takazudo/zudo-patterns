/**
 * radial-dot-ripple-pulse.ts — animated GLSL pattern: concentric dot ripple
 *
 * Dots & Spots family, animated. A regular grid of dots whose RADIUS pulses,
 * with the pulse phase keyed to each dot's distance from the canvas center —
 * so concentric rings of dots breathe outward like ripples on a pond. Motion is
 * host-resolved via `ripplePhase` (NO time math in the shader).
 *
 * CPU/GPU parity is structural-exact: a regular lattice (no hash), same ripple
 * math, so the static frame (ripplePhase=0) matches the GPU u_modActive==0.0
 * branch.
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

const PATTERN_NAME = 'radial-dot-ripple-pulse';
const TWO_PI = Math.PI * 2;
const PALETTE_SIZE = 8;

const BASE_GRID_DIM = 13;

const paramDefs: ParamDef[] = [
  // Mean dot radius as fraction of the lattice cell.
  {
    type: 'slider',
    key: 'baseRadius',
    label: 'Base Radius',
    min: 0.1,
    max: 0.45,
    step: 0.01,
    defaultValue: 0.3,
  },
  // Pulse amplitude as a fraction of the base radius (0 = no breathing).
  {
    type: 'slider',
    key: 'pulseAmount',
    label: 'Pulse Amount',
    min: 0,
    max: 0.9,
    step: 0.05,
    defaultValue: 0.6,
  },
  // Number of concentric rings from center to corner.
  {
    type: 'slider',
    key: 'ringFreq',
    label: 'Ring Frequency',
    min: 0.5,
    max: 8,
    step: 0.5,
    defaultValue: 3,
  },
  // ── Motion carrier ──────────────────────────────────────────────────────────
  // Global ripple phase (radians). Host pre-resolves; NO time math. Default 0.
  {
    type: 'slider',
    key: 'ripplePhase',
    label: 'Ripple Phase',
    min: -TWO_PI,
    max: TWO_PI,
    step: 0.01,
    defaultValue: 0,
  },
  granularityParam(),
];

/**
 * Sine LFO at rate=1, depth=2π sweeps ripplePhase one full cycle per 4s loop,
 * so the rings ripple outward and return exactly to their start at the loop
 * boundary (loopable:true).
 */
const defaultModulations: Record<string, ParamModulation> = {
  ripplePhase: {
    paramKey: 'ripplePhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sine', rate: 1, phase: 0 }],
    depths: [TWO_PI],
  },
};

// scheme-mode: semantic — bg + fg grid dots breathing in concentric rings
export const radialDotRipplePulse: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Radial Dot Ripple Pulse',
  description: 'A grid of dots that pulse outward in concentric ripple rings',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  // Tier 'low': per-pixel single nearest-lattice-dot lookup + radial cosine.
  perfScore: {
    reference: { isolated_p75_ms: 1.6, composite_4_p75_ms: 4.2 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./radial-dot-ripple-pulse.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const baseRadius = getParam(options, paramDefs, 'baseRadius');
      const pulseAmount = getParam(options, paramDefs, 'pulseAmount');
      const ringFreq = getParam(options, paramDefs, 'ringFreq');
      const ripplePhase = getParam(options, paramDefs, 'ripplePhase');

      return {
        u_gridDim: Math.max(1, Math.round(BASE_GRID_DIM * granularity)),
        u_baseRadius: baseRadius,
        u_pulseAmount: pulseAmount,
        u_ringFreq: ringFreq,
        u_ripplePhase: ripplePhase,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const gridDim = Math.max(1, Math.round(BASE_GRID_DIM * granularity));
    const baseRadius = getParam(options, paramDefs, 'baseRadius');
    const pulseAmount = getParam(options, paramDefs, 'pulseAmount');
    const ringFreq = getParam(options, paramDefs, 'ringFreq');
    const ripplePhase = getParam(options, paramDefs, 'ripplePhase');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }
    const [bgR, bgG, bgB] = colors[0];

    const minDim = Math.min(width, height);
    const cell = minDim / gridDim;
    const cx = width * 0.5;
    const cy = height * 0.5;

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const col = Math.floor(x / cell);
        const row = Math.floor(y / cell);
        const dotX = (col + 0.5) * cell;
        const dotY = (row + 0.5) * cell;
        const dx = x - dotX;
        const dy = y - dotY;
        const distNorm = Math.sqrt(dx * dx + dy * dy) / cell;

        // Radial distance of this dot's center from canvas center, normalized.
        const rdx = dotX - cx;
        const rdy = dotY - cy;
        const rDist = Math.sqrt(rdx * rdx + rdy * rdy) / minDim;
        const wave = Math.cos(ripplePhase + rDist * ringFreq * TWO_PI);
        const radius = baseRadius * (1 + pulseAmount * wave);

        let r = bgR;
        let g = bgG;
        let b = bgB;
        if (distNorm < radius) {
          const t = distNorm / Math.max(radius, 1e-4);
          const ci =
            1 +
            ((((col * 3 + row * 7) % (PALETTE_SIZE - 1)) + (PALETTE_SIZE - 1)) %
              (PALETTE_SIZE - 1));
          const [fr, fg2, fb] = colors[ci];
          const disc = 1 - t * t;
          r = bgR + (fr - bgR) * disc;
          g = bgG + (fg2 - bgG) * disc;
          b = bgB + (fb - bgB) * disc;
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
