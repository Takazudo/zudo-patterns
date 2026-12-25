/**
 * lattice-node-flash-pulse.ts — animated GLSL pattern: pulsing intersection dots
 *
 * Grids & Lattices family, animated. Dots sit at every grid intersection and
 * pulse brighter and dimmer together — the whole lattice of nodes flashes in
 * unison. Motion comes from a host-resolved `pulsePhase` (-1..1, modulating dot
 * brightness); NO time math in the shader.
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

const PATTERN_NAME = 'lattice-node-flash-pulse';
const PALETTE_SIZE = 8;

const paramDefs: ParamDef[] = [
  // Number of grid cells across the short edge at granularity 1.
  {
    type: 'slider',
    key: 'gridCells',
    label: 'Grid Cells',
    min: 4,
    max: 32,
    step: 1,
    defaultValue: 10,
  },
  // Dot radius as the distance-to-nearest-intersection threshold.
  {
    type: 'slider',
    key: 'dotRadius',
    label: 'Dot Radius',
    min: 0.05,
    max: 0.45,
    step: 0.01,
    defaultValue: 0.2,
  },
  // ── Motion carrier ──────────────────────────────────────────────────────────
  // Pulse offset -1..1 modulating dot brightness. Host pre-resolves modulation;
  // NO time math. Default MUST be 0 (neutral = static).
  {
    type: 'slider',
    key: 'pulsePhase',
    label: 'Pulse Phase',
    min: -1,
    max: 1,
    step: 0.01,
    defaultValue: 0,
  },
  granularityParam(),
];

/**
 * Sine LFO at rate=1 swings pulsePhase smoothly -1→1→-1 once per 4s loop, so
 * the dots flash bright and dim once. Integer rate → seamless loop.
 */
const defaultModulations: Record<string, ParamModulation> = {
  pulsePhase: {
    paramKey: 'pulsePhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sine', rate: 1, phase: 0 }],
    depths: [1],
  },
};

// scheme-mode: semantic — bg field, fg intersection dots that pulse brightness
export const latticeNodeFlashPulse: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Lattice Node Flash Pulse',
  description: 'Dots sit at every grid intersection and pulse brighter and dimmer together',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  // Tier 'low': grid distance + a hard dot test per pixel, no loops.
  perfScore: {
    reference: { isolated_p75_ms: 0.6, composite_4_p75_ms: 1.1 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./lattice-node-flash-pulse.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const gridCells = getParam(options, paramDefs, 'gridCells');
      const dotRadius = getParam(options, paramDefs, 'dotRadius');
      const pulsePhase = getParam(options, paramDefs, 'pulsePhase');

      return {
        u_gridCells: gridCells * granularity, // granularity folds into cell count
        u_dotRadius: dotRadius,
        u_pulsePhase: pulsePhase,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const gridCells = getParam(options, paramDefs, 'gridCells') * granularity;
    const dotRadius = getParam(options, paramDefs, 'dotRadius');
    const pulsePhase = getParam(options, paramDefs, 'pulsePhase');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }
    const [bgR, bgG, bgB] = colors[0];
    const [dotR, dotG, dotB] = colors[4]; // intersection dot colour

    const shortEdge = Math.min(width, height);

    // Pulse brightness factor in [0,1]; default pulsePhase=0 → b=0.7.
    const b = Math.min(1, Math.max(0, 0.4 + 0.6 * (0.5 + 0.5 * pulsePhase)));

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const gy = (y / shortEdge) * gridCells;
      const fy = gy - Math.floor(gy);
      const dcy = Math.min(fy, 1 - fy);
      for (let x = 0; x < width; x++) {
        const gx = (x / shortEdge) * gridCells;
        const fx = gx - Math.floor(gx);
        const dcx = Math.min(fx, 1 - fx);
        const distNode = Math.sqrt(dcx * dcx + dcy * dcy);
        const onDot = distNode < dotRadius ? 1 : 0;

        // Dot colour scaled by pulse brightness, then composited over bg by mask.
        const litR = bgR + (dotR - bgR) * b;
        const litG = bgG + (dotG - bgG) * b;
        const litB = bgB + (dotB - bgB) * b;

        const r = bgR + (litR - bgR) * onDot;
        const g = bgG + (litG - bgG) * onDot;
        const bb = bgB + (litB - bgB) * onDot;

        const idx = (y * width + x) * 4;
        data[idx] = r;
        data[idx + 1] = g;
        data[idx + 2] = bb;
        data[idx + 3] = 255;
      }
    }

    ctx.putImageData(imageData, 0, 0);
  },
};
