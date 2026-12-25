/**
 * gingham-fade-pulse-cycle.ts — gingham check that cycles its palette (animated)
 *
 * Checks & Plaids family, batch basic-145 (epic pgen#2934 Basics Wave 1).
 *
 * Classic gingham: two overlapping stripe sets (warp + weft) whose overlap is
 * darkest, single-thread regions mid, gaps lightest. The whole check cycles
 * through the palette via a host-resolved phase param (`cyclePhase`, default 0)
 * added to the colour-bucket index — reads as a slow fade through hues. No time
 * math in the shader; motion is host-resolved.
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

const PATTERN_NAME = 'gingham-fade-pulse-cycle';
const PALETTE_SIZE = 8;

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'cyclePhase',
    label: 'Cycle Phase',
    min: -16,
    max: 16,
    step: 0.01,
    defaultValue: 0,
  },
  {
    type: 'slider',
    key: 'checks',
    label: 'Check Count',
    min: 3,
    max: 20,
    step: 1,
    defaultValue: 8,
  },
  granularityParam(),
];

const defaultModulations: Record<string, ParamModulation> = {
  cyclePhase: {
    paramKey: 'cyclePhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [PALETTE_SIZE],
  },
};

// scheme-mode: indexed — gingham overlap/thread/gap cells map to palette[0..7]
export const ginghamFadePulseCycle: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Gingham Fade Pulse Cycle',
  description: 'Gingham check fading through its palette in a slow cycle — minimal GPU cost',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  perfScore: {
    reference: { isolated_p75_ms: 0.5, composite_4_p75_ms: 0.9 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./gingham-fade-pulse-cycle.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const cyclePhase = getParam(options, paramDefs, 'cyclePhase');
      const checks = getParam(options, paramDefs, 'checks');
      return {
        u_checkScale: checks * granularity,
        u_cyclePhase: cyclePhase,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const checks = getParam(options, paramDefs, 'checks');
    const checkScale = checks * granularity;
    const cyclePhase = getParam(options, paramDefs, 'cyclePhase');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const shortEdge = Math.min(width, height);

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const py = (y - height / 2) / shortEdge;
      // Weft stripe on/off (0 or 1) — even/odd check column.
      const weftOn = Math.floor(py * checkScale) % 2 === 0 ? 1 : 0;
      for (let x = 0; x < width; x++) {
        const px = (x - width / 2) / shortEdge;
        const warpOn = Math.floor(px * checkScale) % 2 === 0 ? 1 : 0;

        // Gingham density level: 0 gaps, 1 single thread, 2 overlap.
        const level = warpOn + weftOn;

        // Colour bucket = density level * 2 + cycle phase, so each level lands on
        // a distinct palette band and the whole thing cycles.
        const bucketRaw = level * 2 + Math.floor(cyclePhase);
        const bucket = ((bucketRaw % PALETTE_SIZE) + PALETTE_SIZE) % PALETTE_SIZE;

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
