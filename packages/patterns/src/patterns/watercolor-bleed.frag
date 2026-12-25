// =============================================================================
//   watercolor-bleed — GPU port of watercolor-bleed.ts
// =============================================================================
//
//   Soft overlapping fbm blotches in a few foreground colours, layered with
//   partial alpha over a paper background so the colours bleed and breathe.
//   Each blotch samples fbm at a point offset by a small circle parameterised
//   by the motion `phase`; as phase sweeps (sawtooth 0→2π) the blotches drift
//   around their circle and return to start: seamless.
//
//   Standard lib chunks are prepended by the loader; this file only references
//   them (paletteRGB, patternFragCoord, fbm, simplexNoise2D...).
//
//   CPU/GPU PARITY — KNOWN INTENTIONAL DELTAS:
//     1. Seed-randomized sliders (scale) read their DEFAULT on the GPU; the
//        CPU path seed-randomizes them. Per-seed variety on the GPU comes from
//        u_seed (mixed into the fbm sample coords as seedOff below).
//     2. simplexNoise2D/fbm use a hash22 gradient on the GPU vs the CPU GRAD3
//        permutation table — same documented noise delta as every fbm pattern.
//        Visual character (scale, contrast) matches.

uniform float u_scale;         // fbm spatial scale
uniform float u_edge;          // blotch edge centre (smoothstep) [0..1]
uniform float u_soft;          // blotch edge softness [0..1]
uniform float u_phase;         // already-modulated motion phase (neutral = 0)
uniform float u_granularity;   // zoom knob; larger = coarser

const float TWO_PI = 6.28318530717958647692;

void main() {
  vec2 fragCoord = patternFragCoord();
  vec2 res = u_resolution;
  // Anchor the granularity zoom about the canvas center (Granularity Root Point):
  // recenter the normalized coord by c, scale by (u_scale/u_granularity), then add
  // back c * u_scale. The recenter term is (granularity−1)-shaped — at
  // granularity=1 p == (fragCoord/minDim)*u_scale exactly. Mirrors the CPU twin.
  float minDim = min(res.x, res.y);
  vec2 c = (res * 0.5) / minDim;
  vec2 p = (fragCoord / minDim - c) * (u_scale / u_granularity) + c * u_scale;

  float seedOff = u_seed * 37.0;               // CPU mirror: rand()*37 spatial offset
  float edge = u_edge;
  float soft = max(0.02, u_soft);

  // Paper background base.
  vec3 col = paletteRGB(0);

  // Layer a few fg-colour blotches. Each uses its own circle offset (phase) and
  // its own fbm sample region, blended with partial alpha (mix).
  for (int n = 0; n < 4; n++) {
    float fn = float(n);
    // Circle offset for this blotch — motion enters only here (bounded).
    vec2 circ = 0.35 * vec2(cos(u_phase + fn * 1.5707963), sin(u_phase + fn * 1.5707963));
    vec2 sp = p + circ + vec2(seedOff + fn * 13.0, seedOff - fn * 7.0);

    float f = fbm(sp, 4.0) * 0.5 + 0.5;        // [0,1]
    float blotch = smoothstep(edge, edge + soft, f);

    vec3 ink = paletteRGB(1 + (n % 7));
    // Partial alpha so colours bleed over each other.
    col = mix(col, ink, blotch * 0.6);
  }

  outColor = vec4(col, 1.0);
}
