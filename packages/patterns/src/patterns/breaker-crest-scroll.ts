/**
 * breaker-crest-scroll — breaking-wave crests scrolling across the canvas (animated)
 *
 * Basics Wave 1, batch basic-148 (waves-scallops), epic pgen#2934.
 *
 * Stacked breaking-wave crests: each crest is a sine ridge whose face is shaded
 * by depth bands and whose peak carries a bright foam line. The crests scroll
 * horizontally with the host-resolved `crestPhase` param (default 0). Depth
 * band and foam membership are hard floor()/threshold tests so CPU generate()
 * byte-matches the GPU u_modActive==0.0 static branch. No time math in shader.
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

const PATTERN_NAME = 'breaker-crest-scroll';
const PALETTE_SIZE = 8;

const BASE_ROW = 96; // vertical pitch between crest rows at granularity=1
const TWO_PI = Math.PI * 2;

const paramDefs: ParamDef[] = [
  // Motion carrier — horizontal crest scroll (pixels); host-resolved, default 0.
  {
    type: 'slider',
    key: 'crestPhase',
    label: 'Crest Phase',
    min: -1024,
    max: 1024,
    step: 0.5,
    defaultValue: 0,
  },
  // Structural — crest amplitude (pixels).
  {
    type: 'slider',
    key: 'crestAmp',
    label: 'Crest Amplitude',
    min: 8,
    max: 60,
    step: 1,
    defaultValue: 30,
  },
  // Structural — crest wavelength (pixels per cycle).
  {
    type: 'slider',
    key: 'crestLength',
    label: 'Crest Length',
    min: 80,
    max: 500,
    step: 1,
    defaultValue: 240,
  },
  // Structural — number of depth-shade bands down each crest face.
  {
    type: 'slider',
    key: 'faceBands',
    label: 'Face Bands',
    min: 2,
    max: 7,
    step: 1,
    defaultValue: 4,
  },
  granularityParam(),
];

/** Sawtooth LFO scrolls the crests one full wavelength per 4s loop. */
const defaultModulations: Record<string, ParamModulation> = {
  crestPhase: {
    paramKey: 'crestPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [240],
  },
};

// scheme-mode: indexed — crest faces shade through palette[1..7]; foam = palette[7]
export const breakerCrestScroll: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Breaker Crest Scroll',
  description: 'Breaking-wave crests with foam lines scrolling across the canvas',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Tier 'low': one sin() + a couple of floor()/threshold tests per pixel.
  perfScore: {
    reference: { isolated_p75_ms: 0.7, composite_4_p75_ms: 1.3 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./breaker-crest-scroll.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const crestPhase = getParam(options, paramDefs, 'crestPhase');
      const crestAmp = getParam(options, paramDefs, 'crestAmp');
      const crestLength = getParam(options, paramDefs, 'crestLength');
      const faceBands = getParam(options, paramDefs, 'faceBands');

      return {
        u_row: BASE_ROW / granularity, // granularity folded here
        u_crestPhase: crestPhase,
        u_crestAmp: crestAmp,
        u_crestLength: crestLength,
        u_faceBands: faceBands,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const row = BASE_ROW / granularity;
    const crestPhase = getParam(options, paramDefs, 'crestPhase');
    const crestAmp = getParam(options, paramDefs, 'crestAmp');
    const crestLength = getParam(options, paramDefs, 'crestLength');
    const faceBands = getParam(options, paramDefs, 'faceBands');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    const foamWidth = Math.max(2, row * 0.08);

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        // Which crest row this pixel belongs to, and its baseline.
        const ri = Math.floor(y / row);
        const baseY = ri * row;
        // Crest profile for this row; alternate rows phase-shift by π for stagger.
        // Floored mod 2 (mirrors GLSL mod(ri,2.0)) — robust for negative rows.
        const parity = ri - Math.floor(ri / 2) * 2;
        const stagger = parity * Math.PI;
        const crestY =
          baseY + row * 0.5 + crestAmp * Math.sin(TWO_PI * (x + crestPhase) / crestLength + stagger);

        // Signed depth below the crest line, in pixels.
        const below = y - crestY;
        let r: number;
        let g: number;
        let b: number;
        if (Math.abs(below) <= foamWidth) {
          // Foam crest line — brightest palette entry.
          [r, g, b] = colors[PALETTE_SIZE - 1];
        } else if (below > 0) {
          // Wave face below the crest — depth bands.
          const t = Math.min(1, below / row);
          const bandRaw = Math.floor(t * faceBands);
          const colorIdx = 1 + ((bandRaw + ri) % (PALETTE_SIZE - 2)); // 1..6
          [r, g, b] = colors[colorIdx];
        } else {
          // Trough / sky above the crest — background.
          [r, g, b] = colors[0];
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
