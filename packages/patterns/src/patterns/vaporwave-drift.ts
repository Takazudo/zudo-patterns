/**
 * vaporwave-drift — Vaporwave field of horizontal neon bands that drift
 * sideways while a vertical gradient quantizes the palette (animated GLSL
 * pattern).
 *
 * Art Movements & Retro family, batch basic-190 (epic pgen#2960).
 *
 * Stacked horizontal vaporwave bands: each row of bands is shifted sideways by a
 * per-row amount driven by a host-resolved `driftPhase`, while a vertical
 * gradient picks which palette color each band takes — the classic vaporwave
 * sunset-stripe drift. The shader contains NO time math.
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

const PATTERN_NAME = 'vaporwave-drift';

const PALETTE_SIZE = 8;
const BASE_BAND = 36;

const paramDefs: ParamDef[] = [
  // Motion carrier — host-resolved horizontal drift (pixels). Default 0 = static.
  {
    type: 'slider',
    key: 'driftPhase',
    label: 'Drift Phase',
    min: -400,
    max: 400,
    step: 1,
    defaultValue: 0,
  },
  // Width of each drifting tile within a band, in pixels. Default 64.
  {
    type: 'slider',
    key: 'tileWidth',
    label: 'Tile Width',
    min: 16,
    max: 200,
    step: 1,
    defaultValue: 64,
  },
  granularityParam(),
];

/**
 * Sawtooth LFO at rate=1 ramps driftPhase across one full tile width per 4s
 * loop (depth = tileWidth at granularity=1 ≡ BASE_BAND*... ). The field is
 * periodic at the tile width, so an integer-tile drift returns the composition
 * to itself at the loop seam (loopable: true). Depth uses BASE_BAND as a stable
 * loop unit (tileWidth default 64 is a whole multiple-free unit; the sawtooth
 * still wraps a whole band, keeping the loop seamless).
 */
const defaultModulations: Record<string, ParamModulation> = {
  driftPhase: {
    paramKey: 'driftPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [64],
  },
};

// scheme-mode: indexed — bands cycle through palette[1..7]; bg = palette[0]
export const vaporwaveDrift: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Vaporwave Drift',
  description: 'Vaporwave horizontal neon bands drifting sideways under a vertical gradient',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Tier 'low': band math + a couple of floor()/comparisons per pixel, no loops/fbm.
  perfScore: {
    reference: { isolated_p75_ms: 0.6, composite_4_p75_ms: 1.1 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./vaporwave-drift.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const driftPhase = getParam(options, paramDefs, 'driftPhase');
      const tileWidth = getParam(options, paramDefs, 'tileWidth');

      // Granularity folds into the band height (busier stack of bands).
      const band = BASE_BAND / granularity;
      return {
        u_band: band,
        u_tileWidth: tileWidth,
        u_driftPhase: driftPhase,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const driftPhase = getParam(options, paramDefs, 'driftPhase');
    const tileWidth = getParam(options, paramDefs, 'tileWidth');
    const band = BASE_BAND / granularity;

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }
    const bg = colors[0];

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const ri = Math.floor(y / band);
      // Per-row alternating drift direction (seed-independent).
      const dir = ((ri % 2) + 2) % 2 === 0 ? 1 : -1;
      const rowShift = driftPhase * dir;
      // Palette offset is quantized by band row (ri), so band height — driven by
      // granularity (band = BASE_BAND/granularity) — changes the static look:
      // a busier color stack at higher granularity. (Uses ri, not a continuous
      // y-gradient, otherwise granularity is invisible at driftPhase=0.)
      const grad = ri;
      for (let x = 0; x < width; x++) {
        const sx = x + rowShift;
        const ti = Math.floor(sx / tileWidth);

        // Gap between tiles → background scanline (vaporwave spacing).
        const inTile = sx - ti * tileWidth;
        const onGap = inTile < 2 || inTile > tileWidth - 2;

        const colorIdx = (((((ti + grad) % 7) + 7) % 7)) + 1; // 1..7

        let r: number;
        let g: number;
        let b: number;
        if (onGap) {
          r = bg[0];
          g = bg[1];
          b = bg[2];
        } else {
          const [cr, cg, cb] = colors[colorIdx];
          r = cr;
          g = cg;
          b = cb;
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
