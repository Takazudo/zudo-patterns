/**
 * parallax-layer-scroll.ts — stacked depth layers scrolling at parallaxing
 * speeds (animated GLSL pattern).
 *
 * 3D & Dimensional family, batch basic-174 (animated CPU↔GPU twin).
 *
 * The canvas is split vertically into `layers` horizontal depth bands. Each band
 * is a column-quantised stripe field that scrolls horizontally; nearer bands
 * (lower on screen) scroll faster than far bands, producing depth parallax. A
 * modulatable `scrollPhase` drives the horizontal offset; far bands are darkened
 * for aerial-perspective depth. The shader contains NO time math — scrollPhase is
 * host-resolved per frame.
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

const PATTERN_NAME = 'parallax-layer-scroll';

const PALETTE_SIZE = 8;

const paramDefs: ParamDef[] = [
  // ── Motion carrier (default 0 = static) ──────────────────────────────────────
  {
    type: 'slider',
    key: 'scrollPhase',
    label: 'Scroll Phase',
    min: -10,
    max: 10,
    step: 0.01,
    defaultValue: 0,
  },
  // ── Structural sliders (seedRandomize:false, not modulatable) ────────────────
  // Number of stacked depth layers (horizontal bands).
  {
    type: 'slider',
    key: 'layers',
    label: 'Layers',
    min: 2,
    max: 16,
    step: 1,
    defaultValue: 6,
  },
  // Columns per layer (horizontal stripe density). Folded with granularity.
  {
    type: 'slider',
    key: 'columns',
    label: 'Columns',
    min: 2,
    max: 32,
    step: 1,
    defaultValue: 10,
  },
  // Parallax spread — how much faster near layers scroll than far layers.
  {
    type: 'slider',
    key: 'parallax',
    label: 'Parallax',
    min: 0,
    max: 4,
    step: 0.1,
    defaultValue: 2,
  },
  granularityParam(),
];

const defaultModulations: Record<string, ParamModulation> = {
  scrollPhase: {
    paramKey: 'scrollPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1], // one full column period per loop → seamless horizontal scroll
  },
};

// scheme-mode: indexed — layer stripes cycle through palette[0..7]
export const parallaxLayerScroll: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Parallax Layer Scroll',
  description: 'Stacked depth layers scrolling sideways at parallaxing speeds',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Tier 'low': a couple of floor() ops per pixel, no loops/fbm.
  perfScore: {
    reference: { isolated_p75_ms: 0.6, composite_4_p75_ms: 1.0 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./parallax-layer-scroll.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const scrollPhase = getParam(options, paramDefs, 'scrollPhase');
      const layers = getParam(options, paramDefs, 'layers');
      const columns = getParam(options, paramDefs, 'columns');
      const parallax = getParam(options, paramDefs, 'parallax');

      return {
        u_scrollPhase: scrollPhase,
        u_layers: layers,
        u_columns: columns * granularity, // columns + granularity folded
        u_parallax: parallax,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const scrollPhase = getParam(options, paramDefs, 'scrollPhase');
    const layers = getParam(options, paramDefs, 'layers');
    const columns = getParam(options, paramDefs, 'columns') * granularity;
    const parallax = getParam(options, paramDefs, 'parallax');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const ny = y / height;
      // Layer index (0 = top/far, layers-1 = bottom/near).
      const layer = Math.floor(ny * layers);
      // Near layers (larger index) scroll faster.
      const speed = 1 + (parallax * layer) / layers;
      // Aerial perspective: far layers darker.
      const dark = 0.4 + 0.6 * (layer / Math.max(1, layers - 1));
      for (let x = 0; x < width; x++) {
        const nx = x / width;
        const colF = nx * columns + scrollPhase * speed;
        const col = Math.floor(colF);

        const band = layer + col;
        const bucketRaw = Math.floor(band);
        const bucket = ((bucketRaw % PALETTE_SIZE) + PALETTE_SIZE) % PALETTE_SIZE;

        const [cr, cg, cb] = colors[bucket];
        const idx = (y * width + x) * 4;
        data[idx] = cr * dark;
        data[idx + 1] = cg * dark;
        data[idx + 2] = cb * dark;
        data[idx + 3] = 255;
      }
    }

    ctx.putImageData(imageData, 0, 0);
  },
};
