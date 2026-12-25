/**
 * parallax-ribbons.ts — parallax depth-layer translucent ribbons (animated)
 *
 * GLSL Animated Patterns epic pgen#2637, batch 37 sub pgen#2646.
 *
 * Composites a small FIXED number of wavy translucent ribbon layers
 * (LAYER_COUNT) back-to-front over a dark background. Each ribbon is a
 * sine-undulating horizontal band at a different depth: nearer ribbons are
 * thicker, scroll faster, and are more opaque; far ribbons are thin, slow, and
 * fogged. Overlapping translucent ribbons blend into a layered silk-curtain
 * parallax field. Motion comes from a modulatable `scroll` phase param — the
 * shader contains NO time math; `scroll` is host-resolved per frame.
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

const PATTERN_NAME = 'parallax-ribbons';

const PALETTE_SIZE = 8;

// CONSTANT unroll bound — GLSL loop bounds must be constant, so LAYER_COUNT
// stays a const (not promoted to a uniform).
const LAYER_COUNT = 6;

// Base undulation wavelength (px) of the nearest ribbon before granularity fold.
const BASE_WAVELEN = 420.0;

const TWO_PI = Math.PI * 2;

// Undulation amplitude (0.18 of height) and depth-spread falloff (0.78) are now
// the `waveAmplitude` / `depthSpread` structural sliders below (defaults
// reproduce the old constants).

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'scroll',
    label: 'Scroll',
    min: -2000,
    max: 2000,
    step: 1,
    defaultValue: 0,
  },
  // ── Structural sliders ────────────────────────────────────────────────────
  // seedRandomize:false (0 PRNG draws), not modulatable (scroll carries motion).
  //
  // Ribbon undulation amplitude as a fraction of canvas height. Default 0.18 ≡
  // old hardcoded amplitude factor. Higher → wilder waves.
  {
    type: 'slider',
    key: 'waveAmplitude',
    label: 'Wave Amplitude',
    min: 0,
    max: 0.4,
    step: 0.01,
    defaultValue: 0.18,
  },
  // Depth spread between nearest and farthest ribbon. Default 0.78 ≡ old falloff.
  {
    type: 'slider',
    key: 'depthSpread',
    label: 'Depth Spread',
    min: 0,
    max: 0.95,
    step: 0.01,
    defaultValue: 0.78,
  },
  granularityParam(),
];

const defaultModulations: Record<string, ParamModulation> = {
  scroll: {
    paramKey: 'scroll',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    // One full nearest-ribbon wavelength sweep per loop. Each layer scrolls
    // depth*scroll and the sine wraps at its wavelength → seamless seam.
    depths: [BASE_WAVELEN],
  },
};

function layerDepth(layer: number, depthSpread: number): number {
  return 1.0 - (layer / LAYER_COUNT) * depthSpread;
}

// scheme-mode: indexed — each ribbon uses a palette fg color
export const parallaxRibbons: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Parallax Ribbons',
  description: 'Overlapping translucent wavy ribbons layered in parallax depth',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  // Tier 'low': fixed 6-layer unrolled sine-band math, no fbm.
  perfScore: {
    reference: { isolated_p75_ms: 2.0, composite_4_p75_ms: 4.0 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./parallax-ribbons.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const scroll = getParam(options, paramDefs, 'scroll');
      const waveAmplitude = getParam(options, paramDefs, 'waveAmplitude');
      const depthSpread = getParam(options, paramDefs, 'depthSpread');
      // Granularity folds into the undulation wavelength (finer ribbons).
      return {
        u_waveLen: BASE_WAVELEN / granularity,
        u_scroll: scroll,
        u_waveAmplitude: waveAmplitude,
        u_depthSpread: depthSpread,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const waveLen = BASE_WAVELEN / granularity;
    const scroll = getParam(options, paramDefs, 'scroll');
    const waveAmplitude = getParam(options, paramDefs, 'waveAmplitude');
    const depthSpread = getParam(options, paramDefs, 'depthSpread');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }
    const bg = colors[0];

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        let r = bg[0];
        let g = bg[1];
        let b = bg[2];

        for (let li = LAYER_COUNT - 1; li >= 0; li--) {
          const depth = layerDepth(li, depthSpread);
          const sx = scroll * depth;
          // Ribbon centerline: a sine undulation across x, offset per layer.
          const k = TWO_PI / waveLen;
          const amp = height * waveAmplitude * depth;
          const baseY =
            height * (0.15 + 0.7 * (li / (LAYER_COUNT - 1)));
          const phase = li * 1.7;
          const centerY = baseY + amp * Math.sin((x + sx) * k + phase);
          // Ribbon half-thickness grows with depth (near = thicker).
          const half = (18 + 26 * depth) ;
          const d = Math.abs(y - centerY);
          if (d < half) {
            // Translucent alpha: opaque core, soft edges, fogged by depth.
            const edge = 1.0 - d / half;
            const alpha = edge * (0.35 + 0.5 * depth);
            const ci = 1 + (li % (PALETTE_SIZE - 1));
            const c = colors[ci];
            r = Math.round(r * (1 - alpha) + c[0] * alpha);
            g = Math.round(g * (1 - alpha) + c[1] * alpha);
            b = Math.round(b * (1 - alpha) + c[2] * alpha);
          }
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
