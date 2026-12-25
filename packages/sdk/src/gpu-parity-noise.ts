/**
 * Shared CPU mirror of the value-noise / fBm GLSL used by the basic-168 animated
 * Noise/Flow/Marble twins (epic pgen#2957, sub pgen#2979).
 *
 * These functions are bit-for-bit mirrors of an inline GLSL value-noise that the
 * companion `.frag` files reproduce EXACTLY. Every animated twin in this batch
 * computes its noise field through these helpers on the CPU and through the
 * matching GLSL on the GPU, so the CPU `generate()` static frame byte-matches the
 * GPU `u_modActive == 0.0` branch.
 *
 * The lattice hash is `hash21` from `_gpu-parity-hash.ts` (the audited CPU twin
 * of `lib/hash.glsl`). The interpolation is a Perlin-style quintic smoothstep
 * (`6t^5 − 15t^4 + 10t^3`) and a bilinear lerp — all evaluated through
 * `Math.fround` in the SAME arithmetic order the GLSL uses, so the float32
 * rounding matches the GPU `highp float` path.
 *
 * GLSL → JS faithfulness (the .frag MUST match this exactly):
 *   float vnoise(vec2 p) {
 *     vec2 i = floor(p);
 *     vec2 f = fract(p);
 *     vec2 u = f*f*f*(f*(f*6.0-15.0)+10.0);
 *     float a = hash21(i + vec2(0.0,0.0));
 *     float b = hash21(i + vec2(1.0,0.0));
 *     float c = hash21(i + vec2(0.0,1.0));
 *     float d = hash21(i + vec2(1.0,1.0));
 *     float ab = mix(a, b, u.x);
 *     float cd = mix(c, d, u.x);
 *     return mix(ab, cd, u.y);
 *   }
 *   float fbm(vec2 p, int oct) {
 *     float sum = 0.0; float amp = 0.5; float freq = 1.0;
 *     for (int i = 0; i < MAX_OCT; i++) {
 *       if (i >= oct) break;
 *       sum += amp * vnoise(p * freq);
 *       freq *= 2.0; amp *= 0.5;
 *     }
 *     return sum;
 *   }
 */
import { hash21 } from './gpu-parity-hash.js';

const f = Math.fround;

/** GLSL mix(a, b, t) in float32. */
function mix(a: number, b: number, t: number): number {
  return f(a + f(f(b - a) * t));
}

/** Quintic smoothstep weight 6t^5 − 15t^4 + 10t^3 (float32, GLSL arith order). */
function quintic(t: number): number {
  // f*f*f*(f*(f*6.0-15.0)+10.0)
  const inner = f(f(f(t * 6.0) - 15.0) * t + 10.0);
  return f(f(f(t * t) * t) * inner);
}

/**
 * Value noise in [0,1) at (x, y). Bit-mirror of the GLSL `vnoise` above.
 */
export function valueNoise2D(x: number, y: number): number {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = f(x - ix);
  const fy = f(y - iy);

  const ux = quintic(fx);
  const uy = quintic(fy);

  const a = hash21(ix, iy);
  const b = hash21(ix + 1, iy);
  const c = hash21(ix, iy + 1);
  const d = hash21(ix + 1, iy + 1);

  const ab = mix(a, b, ux);
  const cd = mix(c, d, ux);
  return mix(ab, cd, uy);
}

/**
 * 2D curl noise — divergence-free vector field, the curl of the value-noise
 * scalar potential. Bit-mirror of `curlNoise(vec2)` in helpers2.glsl: same
 * eps=0.001 central differences, same `(dphi/dy, -dphi/dx)` assembly, evaluated
 * through `Math.fround` in the GLSL arithmetic order.
 */
export function curlNoise2D(x: number, y: number): [number, number] {
  const eps = 0.001;
  const n1 = valueNoise2D(x, f(y + eps));
  const n2 = valueNoise2D(x, f(y - eps));
  const n3 = valueNoise2D(f(x + eps), y);
  const n4 = valueNoise2D(f(x - eps), y);
  const dphi_dy = f(f(n1 - n2) / f(2.0 * eps));
  const dphi_dx = f(f(n3 - n4) / f(2.0 * eps));
  return [dphi_dy, f(-dphi_dx)];
}

/**
 * Fractal Brownian motion: `octaves` of `valueNoise2D` at doubling frequency and
 * halving amplitude. Bit-mirror of the GLSL `fbm` above. Returns roughly [0,1)
 * (the geometric amplitude series sums to <1).
 */
export function fbm2D(x: number, y: number, octaves: number): number {
  let sum = 0.0;
  let amp = 0.5;
  let freq = 1.0;
  const oct = Math.max(1, Math.min(6, Math.floor(octaves)));
  for (let i = 0; i < oct; i++) {
    sum = f(sum + f(amp * valueNoise2D(f(x * freq), f(y * freq))));
    freq = f(freq * 2.0);
    amp = f(amp * 0.5);
  }
  return sum;
}
