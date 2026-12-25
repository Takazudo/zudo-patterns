/**
 * kumo-nagare.ts — Japanese drifting clouds (kumo 雲) scrolling sideways
 * (animated GLSL pattern).
 *
 * Batch F: Sky, Water & Snow — japanese-manga (pgen#3033).
 *
 * Kumo-nagare (雲流れ) is the stylised "flowing clouds" motif — billowy cloud
 * scrolls layered across the sky. An fbm height field is thresholded into
 * stacked cloud bands; a host-resolved `drift` phase scrolls the field
 * horizontally so the clouds stream past. The shader contains NO time math —
 * `drift` is host-resolved per frame; default 0 = static.
 *
 * Distinct from water/wave twins: the field is a 2-D fbm CLOUD texture
 * thresholded into billows that scroll sideways — not stripes, rings, or
 * vertical current lines.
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

const PATTERN_NAME = 'kumo-nagare';
const PALETTE_SIZE = 8;

// ── Simplex + fbm mirroring the GPU lib (deterministic, no PRNG) ──────────────
// Mirrors packages/sdk/src/glsl/lib/{hash,noise2d,fbm}.glsl exactly so
// CPU generate() matches the GPU u_modActive==0.0 branch (iqint1 hash → hash22
// gradient → simplex → 5-octave fbm). Kept self-contained per the 3-files-only
// rule. All math is run through Math.fround in GLSL ES highp evaluation order.
const fr = Math.fround;

function iqint1(n: number): number {
  // 32-bit unsigned avalanche hash (Inigo Quilez iqint1).
  n = (n ^ (n << 13)) >>> 0;
  // n = n * (n*n*15731 + 789221) + 1376312589, all mod 2^32.
  const inner = (Math.imul(Math.imul(n, n) >>> 0, 15731) + 789221) >>> 0;
  n = (Math.imul(n, inner) + 1376312589) >>> 0;
  return n;
}

function uintToUnitFloat(n: number): number {
  return fr((n >>> 0) / 4294967296.0);
}

function floatBitsToUint(f: number): number {
  fbBuf.setFloat32(0, fr(f), true);
  return fbBuf.getUint32(0, true);
}
const fbBuf = new DataView(new ArrayBuffer(4));

function hash22(px: number, py: number): [number, number] {
  const a = iqint1(floatBitsToUint(px));
  const b = iqint1((floatBitsToUint(py) + a) >>> 0);
  const c = iqint1((b + 0x9e3779b9) >>> 0);
  const d = iqint1((c + 0x9e3779b9) >>> 0);
  return [uintToUnitFloat(c), uintToUnitFloat(d)];
}

const SIMPLEX_F2 = 0.36602540378443865;
const SIMPLEX_G2 = 0.21132486540518713;

function simplexGrad(cx: number, cy: number): [number, number] {
  const [hx, hy] = hash22(cx, cy);
  return [fr(fr(hx * 2.0) - 1.0), fr(fr(hy * 2.0) - 1.0)];
}

function simplexNoise2D(pxIn: number, pyIn: number): number {
  const px = fr(pxIn);
  const py = fr(pyIn);
  const s = fr(fr(px + py) * SIMPLEX_F2);
  const ix = Math.floor(fr(px + s));
  const iy = Math.floor(fr(py + s));
  const t = fr(fr(ix + iy) * SIMPLEX_G2);
  const x0x = fr(ix - t);
  const x0y = fr(iy - t);
  const d0x = fr(px - x0x);
  const d0y = fr(py - x0y);

  const i1x = d0x > d0y ? 1.0 : 0.0;
  const i1y = d0x > d0y ? 0.0 : 1.0;

  const d1x = fr(fr(d0x - i1x) + SIMPLEX_G2);
  const d1y = fr(fr(d0y - i1y) + SIMPLEX_G2);
  const d2x = fr(fr(d0x - 1.0) + fr(2.0 * SIMPLEX_G2));
  const d2y = fr(fr(d0y - 1.0) + fr(2.0 * SIMPLEX_G2));

  let n0 = 0.0;
  let n1 = 0.0;
  let n2 = 0.0;

  let t0 = fr(0.5 - fr(fr(d0x * d0x) + fr(d0y * d0y)));
  if (t0 >= 0.0) {
    t0 = fr(t0 * t0);
    const [gx, gy] = simplexGrad(ix, iy);
    n0 = fr(fr(fr(t0 * t0)) * fr(fr(gx * d0x) + fr(gy * d0y)));
  }

  let t1 = fr(0.5 - fr(fr(d1x * d1x) + fr(d1y * d1y)));
  if (t1 >= 0.0) {
    t1 = fr(t1 * t1);
    const [gx, gy] = simplexGrad(fr(ix + i1x), fr(iy + i1y));
    n1 = fr(fr(fr(t1 * t1)) * fr(fr(gx * d1x) + fr(gy * d1y)));
  }

  let t2 = fr(0.5 - fr(fr(d2x * d2x) + fr(d2y * d2y)));
  if (t2 >= 0.0) {
    t2 = fr(t2 * t2);
    const [gx, gy] = simplexGrad(fr(ix + 1.0), fr(iy + 1.0));
    n2 = fr(fr(fr(t2 * t2)) * fr(fr(gx * d2x) + fr(gy * d2y)));
  }

  return fr(70.0 * fr(fr(n0 + n1) + n2));
}

// 5-octave fbm, lacunarity 2.0, gain 0.5, normalized — mirrors fbm.glsl.
function fbm(x: number, y: number): number {
  let value = 0.0;
  let amplitude = 1.0;
  let frequency = 1.0;
  let maxAmplitude = 0.0;
  for (let i = 0; i < 5; i++) {
    value = fr(value + fr(simplexNoise2D(fr(x * frequency), fr(y * frequency)) * amplitude));
    maxAmplitude = fr(maxAmplitude + amplitude);
    amplitude = fr(amplitude * 0.5);
    frequency = fr(frequency * 2.0);
  }
  return maxAmplitude > 0.0 ? fr(value / maxAmplitude) : 0.0;
}

const paramDefs: ParamDef[] = [
  // ── Motion carrier ── default 0 (neutral = static). NO time math in shader.
  {
    type: 'slider',
    key: 'drift',
    label: 'Cloud Drift',
    min: -8,
    max: 8,
    step: 0.01,
    defaultValue: 0,
  },
  // ── Structural sliders ──
  {
    type: 'slider',
    key: 'cloudScale',
    label: 'Cloud Scale',
    min: 1.5,
    max: 8,
    step: 0.1,
    defaultValue: 3.5,
  },
  {
    type: 'slider',
    key: 'puffiness',
    label: 'Puffiness',
    min: 0.5,
    max: 4,
    step: 0.1,
    defaultValue: 2,
  },
  granularityParam(),
];

/**
 * Sawtooth LFO at rate=1 ramps `drift` across one full cloud-scale period per
 * 4s loop, scrolling the cloud field horizontally. Integer rate → seamless loop.
 */
const defaultModulations: Record<string, ParamModulation> = {
  drift: {
    paramKey: 'drift',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1],
  },
};

// scheme-mode: indexed — cloud billows banded across palette[0..7]
export const kumoNagare: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Kumo Nagare',
  description: 'Billowy clouds streaming sideways across the sky',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  // Tier 'medium': 5-octave fbm per pixel.
  perfScore: {
    reference: { isolated_p75_ms: 7.0, composite_4_p75_ms: 14.0 },
    tier: 'medium',
  },

  gpu: {
    loadFragSource: () => import('./kumo-nagare.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      // Do NOT call randomizeDefaults() — dispatcher passes rand:()=>0. Use getParam().
      const granularity = getParam(options, paramDefs, 'granularity');
      const drift = getParam(options, paramDefs, 'drift');
      const cloudScale = getParam(options, paramDefs, 'cloudScale');
      const puffiness = getParam(options, paramDefs, 'puffiness');
      return {
        u_drift: drift,
        u_cloudScale: cloudScale * granularity,
        u_puffiness: puffiness,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const cloudScale = getParam(options, paramDefs, 'cloudScale') * granularity;
    const drift = getParam(options, paramDefs, 'drift');
    const puffiness = getParam(options, paramDefs, 'puffiness');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const minDim = Math.max(Math.min(width, height), 1);

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const ny = (y / minDim) * cloudScale;
      for (let x = 0; x < width; x++) {
        const nx = (x / minDim) * cloudScale + drift;
        // Cloud height field: fbm sampled with a horizontal scroll offset.
        const h = fbm(nx, ny) * puffiness;
        const bucketRaw = Math.floor(h * PALETTE_SIZE);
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
