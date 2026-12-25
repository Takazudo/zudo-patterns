// =============================================================================
//   gradient-mesh — GPU port of gradient-mesh.ts
// =============================================================================
//
//   A smooth multi-point gradient. Four fixed colour anchors (fg slots) sit
//   near the canvas corners; each anchor's position orbits slightly on a small
//   circle driven by the motion `phase`. Every pixel is an inverse-distance
//   weighted blend of the four anchor colours → a soft flowing gradient mesh.
//   Because the orbits are circles parameterised by phase (sawtooth 0→2π) the
//   animation returns exactly to its start: seamless.
//
//   Standard lib chunks are prepended by the loader; this file only references
//   them (paletteRGB, patternFragCoord, srgbToLinear...).
//
//   CPU/GPU PARITY — KNOWN INTENTIONAL DELTAS:
//     1. Seed-randomized sliders (spread) read their DEFAULT on the GPU; the
//        CPU path seed-randomizes them. Per-seed variety on the GPU comes from
//        u_seed (seedAngle rotates the whole orbit set below).
//     2. The blend runs in LINEAR space (gamma-correct); the CPU mirror blends
//        in sRGB byte space for speed. Visually matching.

uniform float u_spread;        // anchor inset from corners [0..1]
uniform float u_orbit;         // orbit radius fraction [0..1]
uniform float u_falloff;       // inverse-distance falloff exponent
uniform float u_phase;         // already-modulated motion phase (neutral = 0)
uniform float u_granularity;   // zoom knob; scales the orbit reach

const float TWO_PI = 6.28318530717958647692;

void main() {
  vec2 fragCoord = patternFragCoord();
  vec2 res = u_resolution;
  vec2 uv = fragCoord / res;                   // [0,1]^2

  float seedAngle = u_seed * TWO_PI;           // CPU mirror: rand() * 2π
  float inset = mix(0.1, 0.4, u_spread);
  float orbitR = (u_orbit * 0.15) / u_granularity;

  // Four base anchor positions near the corners.
  vec2 base0 = vec2(inset, inset);
  vec2 base1 = vec2(1.0 - inset, inset);
  vec2 base2 = vec2(1.0 - inset, 1.0 - inset);
  vec2 base3 = vec2(inset, 1.0 - inset);

  // Each anchor orbits on a circle; its phase offset is its index * 90° + seed.
  vec2 a0 = base0 + orbitR * vec2(cos(u_phase + seedAngle),               sin(u_phase + seedAngle));
  vec2 a1 = base1 + orbitR * vec2(cos(u_phase + seedAngle + 1.5707963),   sin(u_phase + seedAngle + 1.5707963));
  vec2 a2 = base2 + orbitR * vec2(cos(u_phase + seedAngle + 3.1415927),   sin(u_phase + seedAngle + 3.1415927));
  vec2 a3 = base3 + orbitR * vec2(cos(u_phase + seedAngle + 4.7123890),   sin(u_phase + seedAngle + 4.7123890));

  // Inverse-distance weights (softened by u_falloff).
  float e = 1.0 + u_falloff * 3.0;
  float w0 = 1.0 / (pow(distance(uv, a0), e) + 1e-3);
  float w1 = 1.0 / (pow(distance(uv, a1), e) + 1e-3);
  float w2 = 1.0 / (pow(distance(uv, a2), e) + 1e-3);
  float w3 = 1.0 / (pow(distance(uv, a3), e) + 1e-3);
  float wsum = w0 + w1 + w2 + w3;

  // Anchor colours: fg slots 1..4, blended in linear space.
  vec3 c0 = srgbToLinear(paletteRGB(1));
  vec3 c1 = srgbToLinear(paletteRGB(2));
  vec3 c2 = srgbToLinear(paletteRGB(3));
  vec3 c3 = srgbToLinear(paletteRGB(4));

  vec3 lin = (c0 * w0 + c1 * w1 + c2 * w2 + c3 * w3) / wsum;
  outColor = vec4(linearToSrgb(lin), 1.0);
}
