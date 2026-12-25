// =============================================================================
//   electric — GPU port of patterns/electric.ts
// =============================================================================
//
//   Branchy electric arcs. A ridged fbm field is sampled at a coordinate that
//   is ROTATED by u_phase about the canvas center, so the filaments writhe as
//   phase sweeps. The glow is pow(amp / abs(ridged), p): bright where the
//   ridged field crosses zero (thin filament cores), dark elsewhere. A hot fg
//   colour forms the core, a darker fg tints the edges, over a near-black bg.
//   Because the sample rotates about the center, a 0 → 2π phase sweep returns
//   to the start orientation — seamless loop.
//
//   CPU/GPU PARITY — KNOWN INTENTIONAL DELTAS:
//     1. Seed-randomized sliders (scale) read their DEFAULT on the GPU; the CPU
//        path seed-randomizes them. Per-seed variety on the GPU comes from
//        u_seed (sample offset). Same documented delta as plasma.
//     2. simplexNoise2D / fbm use a hash22 gradient on GPU vs the CPU GRAD3
//        perm table, so the exact filament layout differs but the character
//        (thin branchy arcs) matches. Same delta as every fbm-based pattern.

uniform float u_scale;         // spatial scale of the fbm field [1..6]
uniform float u_intensity;     // glow amplitude (brightness of arcs) [0.005..0.08]
uniform float u_sharpness;     // glow falloff exponent p [0.8..2.5]
uniform float u_phase;         // already-modulated motion phase (neutral = 0)
uniform float u_granularity;   // zoom knob; larger = coarser field

const float TWO_PI = 6.28318530717958647692;

void main() {
  vec2 fragCoord = patternFragCoord();
  vec2 c = u_resolution * 0.5;

  // Normalized, centered coordinate; scale + granularity control the zoom.
  vec2 p = (fragCoord - c) / u_resolution.y;
  p *= (u_scale / u_granularity) * 3.0;

  // Rotate the SAMPLE coord about the center by u_phase -> seamless writhe.
  float ca = cos(u_phase);
  float sa = sin(u_phase);
  mat2 rot = mat2(ca, sa, -sa, ca);
  vec2 sp = rot * p + vec2(u_seed * 13.0, u_seed * 7.0);

  // Ridged fbm: fold the [-1,1] fbm to a ridged signal whose zeros are the
  // thin filament cores. 4 octaves.
  float n = fbm(sp, 4);
  float ridged = abs(n);
  // Avoid div-by-zero at exact zero crossings.
  ridged = max(ridged, 1e-3);

  // Glow concentrates near the filament cores.
  float glow = pow(u_intensity / ridged, u_sharpness);
  glow = clamp(glow, 0.0, 1.0);

  // Background near-black (bg slot 0), edges from a fg colour, hot core from the
  // brightest fg colour. Two-stage mix: edges first, then hot core on top.
  vec3 bg = paletteRGB(0);
  vec3 edge = paletteRGB(2);
  vec3 core = paletteRGB(1);

  vec3 col = mix(bg, edge, smoothstep(0.0, 0.6, glow));
  col = mix(col, core, smoothstep(0.6, 1.0, glow));

  outColor = vec4(col, 1.0);
}
