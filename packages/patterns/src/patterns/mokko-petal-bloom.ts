/**
 * mokko-petal-bloom.ts — Japanese melon-flower (mokkō) lobed medallion lattice
 * with a radial bloom (animated GLSL pattern).
 *
 * Cultural Patterns +20, Wave 5 — japanese-manga batch-178 (pgen#2991).
 *
 * Mokkō (木瓜) is the lobed melon-flower crest — a rounded medallion with N
 * petal lobes. A grid of mokkō medallions cycles palette colors by petal-lobe
 * angle and radius; a host-resolved `bloom` phase pushes concentric rings
 * outward. The shader contains NO time math — `bloom` is host-resolved per
 * frame; default 0 = static.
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

const PATTERN_NAME = 'mokko-petal-bloom';
const PALETTE_SIZE = 8;
const TWO_PI = Math.PI * 2;

const paramDefs: ParamDef[] = [
  // ── Motion carrier ── default 0 (neutral = static). NO time math in shader.
  {
    type: 'slider',
    key: 'bloom',
    label: 'Bloom',
    min: -8,
    max: 8,
    step: 0.01,
    defaultValue: 0,
  },
  // ── Structural sliders (seedRandomize:false, not modulatable) ──
  {
    type: 'slider',
    key: 'cellSize',
    label: 'Medallion Size',
    min: 40,
    max: 240,
    step: 1,
    defaultValue: 110,
  },
  {
    type: 'slider',
    key: 'lobes',
    label: 'Petal Lobes',
    min: 3,
    max: 10,
    step: 1,
    defaultValue: 5,
  },
  {
    type: 'slider',
    key: 'rings',
    label: 'Ring Count',
    min: 1,
    max: 6,
    step: 1,
    defaultValue: 3,
  },
  granularityParam(),
];

/**
 * Sawtooth LFO at rate=1 ramps `bloom` across one full ring period per 4s loop,
 * pushing the medallion rings outward. Integer rate → seamless loop.
 */
const defaultModulations: Record<string, ParamModulation> = {
  bloom: {
    paramKey: 'bloom',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1],
  },
};

// scheme-mode: indexed — petal rings cycle through palette[0..7]
export const mokkoPetalBloom: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Mokko Petal Bloom',
  description: 'Lobed melon-flower medallions with concentric rings blooming outward',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Tier 'low': one length()/atan() + a couple of trig ops per pixel, no fbm.
  perfScore: {
    reference: { isolated_p75_ms: 0.6, composite_4_p75_ms: 1.0 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./mokko-petal-bloom.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      // Do NOT call randomizeDefaults() — dispatcher passes rand:()=>0. Use getParam().
      const granularity = getParam(options, paramDefs, 'granularity');
      const bloom = getParam(options, paramDefs, 'bloom');
      const cellSize = getParam(options, paramDefs, 'cellSize');
      const lobes = getParam(options, paramDefs, 'lobes');
      const rings = getParam(options, paramDefs, 'rings');
      return {
        u_bloom: bloom,
        u_medallion: cellSize / granularity,
        u_lobes: lobes,
        u_rings: rings,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const cellSize = getParam(options, paramDefs, 'cellSize');
    const medallion = cellSize / granularity;
    const bloom = getParam(options, paramDefs, 'bloom');
    const lobes = getParam(options, paramDefs, 'lobes');
    const rings = getParam(options, paramDefs, 'rings');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const ms = Math.max(medallion, 1);

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        // Tile into a square medallion grid; local coords centered in cell.
        const cx = x / ms - Math.floor(x / ms) - 0.5;
        const cy = y / ms - Math.floor(y / ms) - 0.5;

        const r = Math.sqrt(cx * cx + cy * cy);
        const angle = Math.atan2(cy, cx);

        // Lobed radius: petals bulge the medallion outline.
        const lobed = r * (1 + 0.25 * Math.cos(angle * lobes));
        // Concentric rings pushed outward by bloom.
        const ring = Math.floor(lobed * rings * 2 + bloom);
        const lobeIdx = Math.floor((angle / TWO_PI + 0.5) * lobes);
        const bandRaw = ring + lobeIdx;
        const bucketRaw = Math.floor(bandRaw);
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
