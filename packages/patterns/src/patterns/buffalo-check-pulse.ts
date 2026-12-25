/**
 * buffalo-check-pulse.ts — large two-tone buffalo check whose colors pulse
 * through the palette (animated GLSL pattern)
 *
 * Batch 278 — checks-plaids +5 (animated).
 *
 * Buffalo check is a coarse overlap weave: both-on → dark, one-on → mid,
 * both-off → light. A host-resolved phase (`pulsePhase`) shifts every bucket
 * forward through the palette, so the whole check pulses through colors. The
 * shader contains NO time math — `pulsePhase` is host-resolved per frame
 * (default 0 ⇒ static output matching the CPU u_modActive==0.0 branch).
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

const PATTERN_NAME = 'buffalo-check-pulse';

const PALETTE_SIZE = 8;

const paramDefs: ParamDef[] = [
  // ── Motion carrier ────────────────────────────────────────────────────────
  // Palette-index shift applied to every bucket. Host-resolved per frame;
  // default MUST be 0 (neutral = static).
  {
    type: 'slider',
    key: 'pulsePhase',
    label: 'Pulse Phase',
    min: -8,
    max: 8,
    step: 0.01,
    defaultValue: 0,
  },
  // ── Structural sliders (not modulatable) ──────────────────────────────────
  // Check block size in pixels (at granularity 1).
  {
    type: 'slider',
    key: 'blockSize',
    label: 'Block Size',
    min: 16,
    max: 200,
    step: 1,
    defaultValue: 40,
  },
  granularityParam(),
];

/**
 * Sawtooth LFO ramps pulsePhase across exactly one full palette cycle per 4s
 * loop (depth = PALETTE_SIZE), so the colors pulse one period and wrap
 * seamlessly.
 */
const defaultModulations: Record<string, ParamModulation> = {
  pulsePhase: {
    paramKey: 'pulsePhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [PALETTE_SIZE],
  },
};

// scheme-mode: indexed — light/mid/dark buckets shifted by pulsePhase.
export const buffaloCheckPulse: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Buffalo Check Pulse',
  description: 'Coarse buffalo check whose colors pulse through the palette',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Tier 'low': two floor() + a mod() per pixel, no loops/fbm.
  // Estimated until C2 audit re-runs
  perfScore: {
    reference: { isolated_p75_ms: 0.5, composite_4_p75_ms: 0.9 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./buffalo-check-pulse.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const pulsePhase = getParam(options, paramDefs, 'pulsePhase');
      const blockSize = getParam(options, paramDefs, 'blockSize');

      const blockScale = Math.fround(blockSize / granularity);

      return {
        u_blockScale: blockScale,
        u_pulsePhase: pulsePhase,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const blockSize = getParam(options, paramDefs, 'blockSize');
    const pulsePhase = getParam(options, paramDefs, 'pulsePhase');

    const blockScale = Math.fround(blockSize / granularity);

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    // Base buckets for light / mid / dark before the pulse shift.
    const BASE = [0, 4, 1];

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    const shift = Math.floor(pulsePhase);

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const warp = Math.floor(x / blockScale);
        const weft = Math.floor(y / blockScale);
        const warpOn = ((warp % 2) + 2) % 2;
        const weftOn = ((weft % 2) + 2) % 2;
        const overlap = warpOn + weftOn; // 0 / 1 / 2
        const base = BASE[overlap];
        const bucket = ((base + shift) % PALETTE_SIZE + PALETTE_SIZE) % PALETTE_SIZE;

        const [cr, cg, cb] = colors[bucket];
        const idx = (y * width + x) * 4;
        data[idx] = cr;
        data[idx + 1] = cg;
        data[idx + 2] = cb;
        data[idx + 3] = 255;
      }
    }

    ctx.putImageData(imageData, 0, 0);
  },
};
