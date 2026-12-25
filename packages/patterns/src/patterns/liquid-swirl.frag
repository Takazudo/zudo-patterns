// =============================================================================
//   liquid-swirl — GPU port of packages/patterns/src/patterns/liquid-swirl.ts
// =============================================================================
//
//   Domain-warped marbled "liquid" field. The sample point p is warped by an
//   fbm whose sample CENTRE orbits on a circle driven by phase, then an angular
//   swirl term atan(p) is folded in. The resulting scalar is mapped through the
//   fg ramp for a flowing marble look. Because the only motion is the orbiting
//   centre (a point on a circle) the sawtooth phase sweep loops seamlessly.
//
//   The loader prepends the standard lib chunks; this references their names
//   (fbm, paletteRGB, srgbToLinear, ...).
//
//   CPU/GPU PARITY — KNOWN INTENTIONAL DELTAS:
//     1. Seed-randomized sliders (scale) read their DEFAULT on the GPU.
//     2. The GPU's simplexNoise2D and the CPU's createNoise2D use different
//        gradient tables, so the warp field is NOT byte-identical — but the
//        marbled look matches. Per-seed variety on the GPU comes from u_seed
//        (offsetting the noise domain, mirroring the CPU seedOffset).
//     3. The fg ramp blends in LINEAR space here; the CPU mirror lerps in sRGB
//        byte space for speed. Visually matching.

uniform float u_scale;          // base noise scale (spatial frequency)
uniform float u_warpAmt;        // domain-warp strength
uniform float u_swirl;          // angular swirl weight
uniform float u_phase;          // already-modulated motion phase (neutral = 0)
uniform float u_granularity;    // zoom knob; larger = coarser

const float TWO_PI = 6.28318530717958647692;

// Cyclic colour ramp over the 7 fg palette slots (indices 1..7).
vec3 rampColor(float t) {
  float ft = fract(t) * 7.0;
  int i = int(floor(ft));
  float f = fract(ft);
  vec3 a = paletteRGB(1 + (i % 7));
  vec3 b = paletteRGB(1 + ((i + 1) % 7));
  return linearToSrgb(mix(srgbToLinear(a), srgbToLinear(b), f));
}

void main() {
  vec2 fragCoord = patternFragCoord();
  vec2 c = u_resolution * 0.5;

  float minDim = min(u_resolution.x, u_resolution.y);
  // normalized, centred coords; granularity zooms.
  vec2 p = (fragCoord - c) / minDim * (u_scale * 4.0) / u_granularity;
  vec2 seedOff = vec2(u_seed * 37.0, u_seed * 71.0);

  // Warp-sample centre orbits on a unit circle driven by phase (seamless).
  vec2 orbit = vec2(cos(u_phase), sin(u_phase));

  // First fbm sampled around the orbiting centre -> 2D warp offset.
  vec2 q = vec2(
    fbm(p + orbit + seedOff, 4.0),
    fbm(p + orbit + seedOff + vec2(5.2, 1.3), 4.0)
  );

  // Domain-warp p by q, then a second fbm for the marble body.
  vec2 warped = p + u_warpAmt * q;
  float n = fbm(warped + seedOff, 5.0);

  // Angular swirl term folded in.
  float ang = atan(warped.y, warped.x);
  float v = n + u_swirl * sin(ang * 2.0 + u_phase);

  float t = v * 0.5 + 0.5;
  outColor = vec4(rampColor(t), 1.0);
}
