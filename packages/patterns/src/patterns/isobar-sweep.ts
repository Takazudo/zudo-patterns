/**
 * isobar-sweep.ts — weather-map isobar contour lines that drift across the
 * canvas (animated GLSL pattern).
 *
 * Science & Diagrams family, batch basic-192 (epic pgen#2960).
 *
 * Builds a smooth pressure field from a radial well plus a directional gradient,
 * then quantizes it into isobar bands. The modulatable `driftPhase` carrier
 * advances the field along the drift axis, so the isobars sweep across the map
 * like a moving pressure system. The shader contains NO time math — `driftPhase`
 * is host-resolved per frame.
 *
 * Distinct slug from the existing static `isobar-drift` / `isobar-map` patterns.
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

const PATTERN_NAME = 'isobar-sweep';

const PALETTE_SIZE = 8;
const TWO_PI = Math.PI * 2;

const paramDefs: ParamDef[] = [
  // Motion carrier — host-resolved field drift. Default 0 = static.
  {
    type: 'slider',
    key: 'driftPhase',
    label: 'Drift Phase',
    min: -10,
    max: 10,
    step: 0.01,
    defaultValue: 0,
  },
  // Number of isobar bands the pressure field is quantized into.
  {
    type: 'slider',
    key: 'isobars',
    label: 'Isobars',
    min: 3,
    max: 16,
    step: 1,
    defaultValue: 8,
  },
  // Radial pressure-well depth (how strongly the field curves about center).
  {
    type: 'slider',
    key: 'wellDepth',
    label: 'Well Depth',
    min: 0,
    max: 4,
    step: 0.1,
    defaultValue: 2,
  },
  // Isobar line thickness (fraction of a band).
  {
    type: 'slider',
    key: 'lineWidth',
    label: 'Line Width',
    min: 0.04,
    max: 0.45,
    step: 0.01,
    defaultValue: 0.2,
  },
  granularityParam(),
];

const defaultModulations: Record<string, ParamModulation> = {
  driftPhase: {
    paramKey: 'driftPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1], // one full band period per loop → seamless drift
  },
};

// scheme-mode: indexed — isobar bands cycle through palette[0..7]
export const isobarSweep: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Isobar Sweep',
  description: 'Weather-map isobar contours sweeping across the canvas',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Tier 'low': one sqrt + one sin() + a floor() bucket per pixel, no loops/fbm.
  perfScore: {
    reference: { isolated_p75_ms: 0.6, composite_4_p75_ms: 1.0 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./isobar-sweep.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const driftPhase = getParam(options, paramDefs, 'driftPhase');
      const isobars = getParam(options, paramDefs, 'isobars');
      const wellDepth = getParam(options, paramDefs, 'wellDepth');
      const lineWidth = getParam(options, paramDefs, 'lineWidth');
      return {
        u_isobars: Math.fround(isobars * granularity),
        u_driftPhase: driftPhase,
        u_wellDepth: wellDepth,
        u_lineWidth: lineWidth,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const driftPhase = getParam(options, paramDefs, 'driftPhase');
    const wellDepth = getParam(options, paramDefs, 'wellDepth');
    const lineWidth = getParam(options, paramDefs, 'lineWidth');
    const isobars = Math.fround(getParam(options, paramDefs, 'isobars') * granularity);

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const shortEdge = Math.min(width, height);

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const py = Math.fround((y - height / 2) / shortEdge);
      for (let x = 0; x < width; x++) {
        const px = Math.fround((x - width / 2) / shortEdge);

        // Pressure field: a radial well plus a directional gradient. Same order
        // as the .frag. driftPhase advances the directional term.
        const r = Math.fround(Math.sqrt(Math.fround(px * px) + Math.fround(py * py)));
        const well = Math.fround(Math.fround(-r) * wellDepth);
        const grad = Math.fround(
          Math.sin(Math.fround(Math.fround(px + driftPhase) * TWO_PI)),
        );
        // field in roughly [-something, something]; map into band space below.
        const field = Math.fround(well + Math.fround(grad * 0.5));

        // Quantize to isobar bands.
        const scaled = Math.fround(field * isobars);
        const band = Math.floor(scaled);
        const frac = Math.fround(scaled - band);
        // distance to nearest band boundary (frac near 0 OR near 1).
        const lineDist = Math.fround(Math.min(frac, Math.fround(1 - frac)));
        const onLine = lineDist < Math.fround(lineWidth * 0.5) ? 1 : 0;

        // Bucket: line uses palette[1]; fills cycle palette[2..7] (6 colors).
        let bucket: number;
        if (onLine) {
          bucket = 1;
        } else {
          bucket = (((band % 6) + 6) % 6) + 2;
        }
        const cr = colors[bucket][0];
        const cg = colors[bucket][1];
        const cb = colors[bucket][2];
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
