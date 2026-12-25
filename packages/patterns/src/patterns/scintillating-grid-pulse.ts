/**
 * scintillating-grid-pulse.ts — Hermann/scintillating grid with pulsing intersection disks (animated GLSL pattern)
 *
 * Batch 281 — optical-illusions +5 (animated).
 *
 * The scintillating-grid illusion: dark cells separated by light bars, with
 * bright disks at the bar intersections that appear to flicker. A host-resolved
 * phase param (`pulsePhase`) drives the disk radius (via abs(), so a sine LFO
 * makes the disks grow-shrink-grow), producing the scintillation. The shader
 * contains NO time math — `pulsePhase` is host-resolved per frame (default 0 ⇒
 * radius 0 ⇒ static output matching the CPU u_modActive==0.0 branch).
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

const PATTERN_NAME = 'scintillating-grid-pulse';

const PALETTE_SIZE = 8;

const paramDefs: ParamDef[] = [
  // ── Motion carrier ────────────────────────────────────────────────────────
  // Intersection-disk radius (fraction of cell pitch); abs() applied downstream.
  // Default MUST be 0 (neutral = static, Convention 2) → radius 0 → no disks.
  {
    type: 'slider',
    key: 'pulsePhase',
    label: 'Pulse Phase',
    min: -0.5,
    max: 0.5,
    step: 0.005,
    defaultValue: 0,
  },
  // ── Structural sliders (seedRandomize:false, not modulatable) ──────────────
  // Cell pitch in pixels (at granularity 1).
  {
    type: 'slider',
    key: 'cellSize',
    label: 'Cell Size',
    min: 16,
    max: 120,
    step: 1,
    defaultValue: 44,
  },
  // Bar (grid-line) half-thickness as a fraction of the cell pitch.
  {
    type: 'slider',
    key: 'bar',
    label: 'Bar',
    min: 0.04,
    max: 0.3,
    step: 0.005,
    defaultValue: 0.12,
  },
  granularityParam(),
];

/**
 * Sine LFO swings pulsePhase symmetrically about 0 across the 4s loop; the
 * downstream abs() turns that into a grow-shrink-grow disk pulse that returns to
 * radius 0 (neutral) at the loop seam (`loopable: true`).
 */
const defaultModulations: Record<string, ParamModulation> = {
  pulsePhase: {
    paramKey: 'pulsePhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sine', rate: 1, phase: 0 }],
    depths: [0.3],
  },
};

// scheme-mode: indexed — cell=palette[1], bar=palette[2], disk=palette[4]
export const scintillatingGridPulse: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Scintillating Grid Pulse',
  description: 'Scintillating grid whose intersection disks pulse and flicker',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Tier 'low': fract/min/length + a couple of branches per pixel, no loops/fbm.
  // Estimated until C2 audit re-runs.
  perfScore: {
    reference: { isolated_p75_ms: 1.0, composite_4_p75_ms: 1.8 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./scintillating-grid-pulse.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const pulsePhase = getParam(options, paramDefs, 'pulsePhase');
      const cellSize = getParam(options, paramDefs, 'cellSize');
      const bar = getParam(options, paramDefs, 'bar');

      // Same fold order as generate(): cell pitch shrinks as granularity grows.
      const cell = Math.fround(cellSize / granularity);

      // Uniform list — same order as 'uniform float …' in the .frag.
      return {
        u_cell: cell,
        u_bar: bar,
        u_pulsePhase: pulsePhase,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const pulsePhase = getParam(options, paramDefs, 'pulsePhase');
    const cellSize = getParam(options, paramDefs, 'cellSize');
    const bar = getParam(options, paramDefs, 'bar');

    const cell = Math.fround(cellSize / granularity);
    const radius = Math.abs(pulsePhase);

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const gy = (y / cell) - Math.floor(y / cell);
      const dNodeY = Math.min(gy, 1 - gy);
      for (let x = 0; x < width; x++) {
        const gx = (x / cell) - Math.floor(x / cell);
        const dNodeX = Math.min(gx, 1 - gx);

        const onBar = dNodeX < bar || dNodeY < bar;
        const nodeDist = Math.sqrt(dNodeX * dNodeX + dNodeY * dNodeY);
        const onDisk = nodeDist < radius;

        // Matches the GPU static branch: disk→4, bar→2, cell interior→1.
        const bucket = onDisk ? 4 : onBar ? 2 : 1;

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
