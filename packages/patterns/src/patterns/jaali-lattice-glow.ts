/**
 * jaali-lattice-glow.ts — pierced Mughal jaali stone lattice with a glowing
 * aperture color cycle (animated GLSL pattern).
 *
 * Cultural Patterns +20 Wave 5, family indian-sea.
 *
 * Jaali is the Indo-Islamic craft of pierced stone screens — overlapping circle
 * and star apertures carved on a square grid. Here each cell hosts a circular
 * aperture (with a four-point star overlap) framed by lattice bars; the aperture
 * is colored by cell index. A modulatable `glowPhase` shifts the cell→palette
 * mapping so the lattice glow ripples diagonally across the grid. The shader
 * contains NO time math — `glowPhase` is host-resolved per frame.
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

const PATTERN_NAME = 'jaali-lattice-glow';

const PALETTE_SIZE = 8;

// Base cell count across the short edge. Folded by granularity (busier = more
// apertures). Aperture size / lattice bar width / color rate are structural
// sliders below.
const BASE_CELLS = 7;

const paramDefs: ParamDef[] = [
  // ── Motion carrier ───────────────────────────────────────────────────────
  // Diagonal glow phase added to the cell→palette mapping. Host pre-resolves it
  // (resolveModulatedParams runs before buildUniforms/generate). NO time math in
  // the shader. Default MUST be 0 (neutral = static output).
  {
    type: 'slider',
    key: 'glowPhase',
    label: 'Glow Phase',
    min: -8,
    max: 8,
    step: 0.01,
    defaultValue: 0,
  },
  // ── Structural sliders (seedRandomize:false, not modulatable) ─────────────
  // Aperture radius as a fraction of the cell half-size (pierced opening).
  {
    type: 'slider',
    key: 'apertureSize',
    label: 'Aperture Size',
    min: 0.2,
    max: 0.8,
    step: 0.01,
    defaultValue: 0.46,
  },
  // Lattice bar thickness framing each aperture (fraction of cell half-size).
  {
    type: 'slider',
    key: 'latticeBar',
    label: 'Lattice Bar',
    min: 0.02,
    max: 0.3,
    step: 0.01,
    defaultValue: 0.12,
  },
  // Palette bands per cell — how fast aperture color cycles diagonally.
  {
    type: 'slider',
    key: 'colorRate',
    label: 'Color Rate',
    min: 0.2,
    max: 3,
    step: 0.05,
    defaultValue: 1,
  },
  // ── B-type granularity ────────────────────────────────────────────────────
  granularityParam(),
];

/**
 * Sawtooth LFO at rate=1 ramps glowPhase by one full cell period per 4s loop,
 * so the aperture glow ripples diagonally and wraps seamlessly. Integer rate
 * guarantees the LFO returns to its start value at loop end.
 */
const defaultModulations: Record<string, ParamModulation> = {
  glowPhase: {
    paramKey: 'glowPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1],
  },
};

// scheme-mode: indexed — pierced apertures cycle through palette[0..7]
export const jaaliLatticeGlow: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Jaali Lattice Glow',
  description: 'Pierced Mughal jaali lattice glowing color diagonally — minimal GPU cost',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  perfScore: {
    reference: { isolated_p75_ms: 0.6, composite_4_p75_ms: 1.0 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./jaali-lattice-glow.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const glowPhase = getParam(options, paramDefs, 'glowPhase');
      const apertureSize = getParam(options, paramDefs, 'apertureSize');
      const latticeBar = getParam(options, paramDefs, 'latticeBar');
      const colorRate = getParam(options, paramDefs, 'colorRate');

      return {
        u_cells: BASE_CELLS * granularity,
        u_glowPhase: glowPhase,
        u_apertureSize: apertureSize,
        u_latticeBar: latticeBar,
        u_colorRate: colorRate,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const cells = BASE_CELLS * granularity;
    const glowPhase = getParam(options, paramDefs, 'glowPhase');
    const apertureSize = getParam(options, paramDefs, 'apertureSize');
    const latticeBar = getParam(options, paramDefs, 'latticeBar');
    const colorRate = getParam(options, paramDefs, 'colorRate');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }
    const [br, bg, bb] = colors[0];

    const shortEdge = Math.min(width, height);
    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const uy = (y / shortEdge) * cells;
      for (let x = 0; x < width; x++) {
        const ux = (x / shortEdge) * cells;

        const cxIdx = Math.floor(ux);
        const cyIdx = Math.floor(uy);
        const fx = ux - cxIdx;
        const fy = uy - cyIdx;

        // Pierced aperture: circle overlapped with a 45°-rotated square (star).
        const lx = fx - 0.5;
        const ly = fy - 0.5;
        const dCircle = Math.sqrt(lx * lx + ly * ly);
        const dStar = (Math.abs(lx) + Math.abs(ly)) * 0.70710678;
        const dAperture = Math.min(dCircle, dStar);
        // Inside the aperture, but not inside the lattice bar frame edge.
        const insideAperture =
          dAperture <= apertureSize && dAperture >= latticeBar * 0.5;

        const idx = (y * width + x) * 4;
        if (insideAperture) {
          const bandRaw = Math.floor((cxIdx + cyIdx) * colorRate + glowPhase);
          const bucket = ((bandRaw % PALETTE_SIZE) + PALETTE_SIZE) % PALETTE_SIZE;
          const [cr, cg, cb] = colors[bucket];
          data[idx] = cr;
          data[idx + 1] = cg;
          data[idx + 2] = cb;
        } else {
          data[idx] = br;
          data[idx + 1] = bg;
          data[idx + 2] = bb;
        }
        data[idx + 3] = 255;
      }
    }

    ctx.putImageData(imageData, 0, 0);
  },
};
