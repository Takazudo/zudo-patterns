// =============================================================================
//   barber-shimmer — GPU port of barber-shimmer.ts
// =============================================================================
//
//   Diagonal stripes that scroll endlessly like a barber pole. The stripe
//   coordinate `s = fract((x + y) * freq - phase/2π)` cycles a band index that
//   maps onto the foreground colour ramp. Because the scroll lives inside
//   fract(), one sawtooth sweep of phase (0→2π) advances the pole by exactly
//   one full stripe period and loops seamlessly.
//
//   Standard lib chunks are prepended by the loader; this file only references
//   them (paletteRGB, patternFragCoord, srgbToLinear...).
//
//   CPU/GPU PARITY — KNOWN INTENTIONAL DELTAS:
//     1. Seed-randomized sliders (frequency) read their DEFAULT on the GPU;
//        the CPU path seed-randomizes them. Per-seed variety on the GPU comes
//        from u_seed (seedShift below).
//     2. The colour ramp blends in LINEAR space (gamma-correct); the CPU
//        mirror blends in sRGB byte space for speed. Visually matching.

uniform float u_freq;          // stripe spatial frequency
uniform float u_baseK;         // PRE-granularity stripe scale (= u_freq*0.001).
                               // Anchors the granularity zoom of the stripe-
                               // normal phase about the canvas center (see the
                               // "Granularity Root Point" block in main()). At
                               // granularity=1, u_baseK == the folded k and the
                               // recenter term vanishes (identity-at-1).
uniform float u_bands;         // number of fg colours cycled per period [1..7]
uniform float u_sharp;         // stripe edge sharpness [0..1]
uniform float u_phase;         // already-modulated motion phase (neutral = 0)
uniform float u_granularity;   // zoom knob; larger = coarser

const float TWO_PI = 6.28318530717958647692;

// Cyclic colour ramp over a runtime number of fg slots (indices 1..7).
vec3 rampColor(float t, int bands) {
  float ft = fract(t) * float(bands);
  int i = int(floor(ft));
  float f = fract(ft);
  vec3 a = paletteRGB(1 + (i % bands));
  vec3 b = paletteRGB(1 + ((i + 1) % bands));
  return linearToSrgb(mix(srgbToLinear(a), srgbToLinear(b), f));
}

void main() {
  vec2 fragCoord = patternFragCoord();

  float k = u_baseK / u_granularity;          // == (u_freq*0.001)/u_granularity
  float seedShift = u_seed;                   // CPU mirror: rand()

  // ── Granularity Root Point — anchor the stripe-normal phase at CENTER ────────
  // Naively `(x+y)*k` pins the stripe phase to 0 at the top-left corner, so
  // granularity zooms the grating out of the corner. Re-root the stripe-normal
  // axis (x+y) about the canvas centre. MUST mirror centeredCoord() in
  // generators/_setup.ts float-for-float, called per-axis in pixel space
  // (minDim=1, baseScale=u_baseK, granularity passed as its reciprocal since k
  // divides by granularity). The recentered stripe coordinate is wx + wy; at
  // granularity=1, k == u_baseK and wx+wy == (x+y)*k exactly (identity-at-1).
  float cx = 0.5 * u_resolution.x;
  float cy = 0.5 * u_resolution.y;
  float wx = (fragCoord.x - cx) * k + cx * u_baseK;
  float wy = (fragCoord.y - cy) * k + cy * u_baseK;

  // Diagonal stripe coordinate, scrolled by phase. fract() keeps it periodic.
  float s = fract(wx + wy - u_phase / TWO_PI + seedShift);

  int bands = int(clamp(u_bands, 1.0, 7.0));

  // Sharpen the stripe boundaries toward hard bands as u_sharp → 1.
  float banded = floor(s * float(bands)) / float(bands);
  float st = mix(s, banded, u_sharp);

  outColor = vec4(rampColor(st, bands), 1.0);
}
