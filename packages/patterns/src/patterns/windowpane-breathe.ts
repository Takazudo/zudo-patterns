/**
 * windowpane-breathe.ts — windowpane grid whose mullion thickness breathes (animated)
 *
 * GLSL Animated Patterns epic pgen#2934, batch-144 grids-lattices.
 *
 * A windowpane grid: each cell is a coloured pane (palette[1..7]) framed by a
 * mullion drawn in palette[0]. A host-resolved `breathePhase` adds to the
 * integer mullion half-thickness so the frame breathes thicker/thinner in a
 * seamless loop. NO time math in the shader. The threshold is an integer pixel
 * count, so the static (neutral phase) output is byte-stable CPU↔GPU.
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

const PATTERN_NAME = 'windowpane-breathe';

const PALETTE_SIZE = 8;
const BASE_CELLS = 8;

const paramDefs: ParamDef[] = [
  // Mullion breathe phase (px added to base half-thickness). Default 0.
  {
    type: 'slider',
    key: 'breathePhase',
    label: 'Breathe Phase',
    min: 0,
    max: 8,
    step: 0.01,
    defaultValue: 0,
  },
  // Base mullion half-thickness in pixels. Structural, no motion.
  {
    type: 'slider',
    key: 'mullion',
    label: 'Mullion',
    min: 1,
    max: 12,
    step: 1,
    defaultValue: 3,
  },
  granularityParam(),
];

const defaultModulations: Record<string, ParamModulation> = {
  breathePhase: {
    paramKey: 'breathePhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'triangle', rate: 1, phase: 0 }],
    depths: [4], // triangle in/out → mullion grows then shrinks per loop
  },
};

// scheme-mode: indexed — panes use palette[1..7], mullion uses palette[0]
export const windowpaneBreathe: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Windowpane Breathe',
  description: 'Windowpane grid whose mullion frame breathes — minimal GPU cost',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Tier 'low': a few min/floor ops per pixel, no loops/fbm.
  perfScore: {
    reference: { isolated_p75_ms: 0.5, composite_4_p75_ms: 0.9 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./windowpane-breathe.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const breathePhase = getParam(options, paramDefs, 'breathePhase');
      const mullion = getParam(options, paramDefs, 'mullion');

      const u_cellCount = Math.fround(BASE_CELLS * granularity);
      const u_breathePhase = Math.fround(breathePhase);
      const u_mullion = Math.fround(mullion);

      return {
        u_cellCount,
        u_breathePhase,
        u_mullion,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const breathePhase = getParam(options, paramDefs, 'breathePhase');
    const mullion = getParam(options, paramDefs, 'mullion');

    const cellCount = Math.fround(BASE_CELLS * granularity);
    const phase = Math.fround(breathePhase);
    const mul = Math.fround(mullion);

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const shortEdge = Math.min(width, height);
    const cell = shortEdge / Math.max(cellCount, 1);

    // Integer mullion threshold — breathes with the host-resolved phase.
    const thresh = Math.floor(mul + phase);

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const giy = Math.floor(y / cell);
      const localY = y - giy * cell;
      const ey = Math.min(localY, cell - localY);
      for (let x = 0; x < width; x++) {
        const gix = Math.floor(x / cell);
        const localX = x - gix * cell;
        const ex = Math.min(localX, cell - localX);
        const edge = Math.min(ex, ey);

        let bucket: number;
        if (Math.floor(edge) < thresh) {
          bucket = 0; // mullion
        } else {
          const band = gix + giy;
          bucket = (((band % (PALETTE_SIZE - 1)) + (PALETTE_SIZE - 1)) % (PALETTE_SIZE - 1)) + 1;
        }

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
