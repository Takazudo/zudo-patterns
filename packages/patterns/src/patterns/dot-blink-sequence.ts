/**
 * dot-blink-sequence.ts — animated GLSL pattern: sequential dot blink
 *
 * Dots & Spots family, animated. A grid of dots that blink ON in sequence: each
 * dot's lit window is keyed to a per-cell sequence index, so a bright pulse
 * sweeps across the grid in reading order (like a chasing marquee). Motion is
 * host-resolved via `blinkPhase` (NO time math in the shader).
 *
 * CPU/GPU parity: regular lattice (no hash) + same sequence math; static frame
 * matches the GPU u_modActive==0.0 branch.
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

const PATTERN_NAME = 'dot-blink-sequence';
const PALETTE_SIZE = 8;

const BASE_GRID_DIM = 10;

const paramDefs: ParamDef[] = [
  // Dot radius as fraction of the lattice cell.
  {
    type: 'slider',
    key: 'dotRadius',
    label: 'Dot Radius',
    min: 0.1,
    max: 0.45,
    step: 0.01,
    defaultValue: 0.3,
  },
  // Fraction of the cycle each dot stays lit (duty cycle).
  {
    type: 'slider',
    key: 'litWidth',
    label: 'Lit Width',
    min: 0.05,
    max: 0.6,
    step: 0.01,
    defaultValue: 0.25,
  },
  // Dimmed brightness of unlit dots (0 = fully off).
  {
    type: 'slider',
    key: 'offLevel',
    label: 'Off Level',
    min: 0,
    max: 0.5,
    step: 0.02,
    defaultValue: 0.12,
  },
  // ── Motion carrier ──────────────────────────────────────────────────────────
  // Sequence playhead (0..1 wraps one full sweep). Host pre-resolves; NO time
  // math. Default MUST be 0.
  {
    type: 'slider',
    key: 'blinkPhase',
    label: 'Blink Phase',
    min: -10,
    max: 10,
    step: 0.01,
    defaultValue: 0,
  },
  granularityParam(),
];

/**
 * Sawtooth LFO at rate=1, depth=1 ramps blinkPhase across one full sweep of the
 * sequence per 4s loop. The sweep wraps at the cycle boundary so the marquee
 * returns to its start at the loop end (loopable:true).
 */
const defaultModulations: Record<string, ParamModulation> = {
  blinkPhase: {
    paramKey: 'blinkPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1],
  },
};

// scheme-mode: semantic — bg + fg grid dots blinking on in sweep sequence
export const dotBlinkSequence: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Dot Blink Sequence',
  description: 'A dot grid blinking on in a chasing reading-order sequence',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  // Tier 'low': per-pixel single nearest-lattice-dot lookup + sequence window.
  perfScore: {
    reference: { isolated_p75_ms: 1.5, composite_4_p75_ms: 4.0 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./dot-blink-sequence.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const dotRadius = getParam(options, paramDefs, 'dotRadius');
      const litWidth = getParam(options, paramDefs, 'litWidth');
      const offLevel = getParam(options, paramDefs, 'offLevel');
      const blinkPhase = getParam(options, paramDefs, 'blinkPhase');

      return {
        u_gridDim: Math.max(1, Math.round(BASE_GRID_DIM * granularity)),
        u_dotRadius: dotRadius,
        u_litWidth: litWidth,
        u_offLevel: offLevel,
        u_blinkPhase: blinkPhase,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const gridDim = Math.max(1, Math.round(BASE_GRID_DIM * granularity));
    const dotRadius = getParam(options, paramDefs, 'dotRadius');
    const litWidth = getParam(options, paramDefs, 'litWidth');
    const offLevel = getParam(options, paramDefs, 'offLevel');
    const blinkPhase = getParam(options, paramDefs, 'blinkPhase');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }
    const [bgR, bgG, bgB] = colors[0];

    const minDim = Math.min(width, height);
    const cell = minDim / gridDim;
    const dotPx = dotRadius * cell;
    const invDot = 1 / dotPx;
    // Sequence length spans the visible grid (reading order).
    const cols = Math.ceil(width / cell);
    const rows = Math.ceil(height / cell);
    const seqLen = Math.max(1, cols * rows);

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
        const dist = Math.sqrt(dx * dx + dy * dy) * invDot;

        let r = bgR;
        let g = bgG;
        let b = bgB;
        if (dist < 1) {
          // Per-cell sequence position in [0,1).
          const seqPos = (((col + row * cols) % seqLen) + seqLen) % seqLen / seqLen;
          // Distance (wrapped) of this cell's slot from the moving playhead.
          let delta = (seqPos - blinkPhase) % 1;
          delta = ((delta % 1) + 1) % 1;
          // Lit when within the lit window at the front of the sweep.
          const lit = delta < litWidth ? 1 - delta / litWidth : 0;
          const bright = offLevel + (1 - offLevel) * lit;
          const ci = 1 + (((col * 5 + row * 11) % (PALETTE_SIZE - 1)) + (PALETTE_SIZE - 1)) % (PALETTE_SIZE - 1);
          const [fr, fg2, fb] = colors[ci];
          const disc = (1 - dist * dist) * bright;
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
