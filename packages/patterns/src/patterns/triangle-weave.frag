// =============================================================================
//   triangle-weave — GPU port of triangle-weave.ts
// =============================================================================
//
//   Triangular grid (skewed coords yield tri cells) where each triangle's
//   colour cycles through the fg ramp driven by sin(phase + triId), giving a
//   shimmering woven look. Motion comes entirely from the modulatable `phase`
//   param (host-resolved, passed as u_phase). No time math here.
//
//   Standard uniforms consumed (from lib/uniforms.glsl):
//     u_resolution, u_seed, u_palette[24], v_uv, outColor
//
//   CPU/GPU PARITY — KNOWN INTENTIONAL DELTAS:
//     1. Seed-randomized sliders (triPx) read their DEFAULT on the GPU, whereas
//        the CPU path seed-randomizes them. Per-seed variety on the GPU comes
//        from u_seed below (mixed into the per-triangle id hash).

uniform float u_triPx;         // triangle cell size in px (seed-randomized on CPU)
uniform float u_shimmer;       // colour-cycle amplitude across the fg ramp [0..1]
uniform float u_colorIndex;    // base offset into the fg ramp [0..6]
uniform float u_phase;         // already-modulated motion phase (neutral = 0)
uniform float u_granularity;   // zoom knob; larger = coarser

const float TWO_PI = 6.28318530717958647692;

// Cyclic colour ramp over the 7 fg slots (indices 1..7), gamma-correct mix.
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

  float cs = max(2.0, u_triPx * u_granularity);

  // Granularity Root Point — anchor the triangular lattice about the canvas CENTER
  // (see pattern-spec §"Granularity Root Point"). granularity multiplies cs, so the
  // lattice-coord scale is 1/cs. Recenter the pre-skew lattice coord about the pixel
  // center so the central triangle stays fixed as cs grows: p = (frag − c)/cs + c/triPx.
  // At granularity=1, cs == u_triPx and this collapses to fragCoord/cs (identity-at-1).
  // Mirrors the (x−c)/cs + c/triPx recenter in triangle-weave.ts generate().
  vec2 cPix = 0.5 * u_resolution;
  // Skew coords into a parallelogram lattice, then split each rhombus into two
  // triangles by which side of the diagonal the local point falls on.
  vec2 p = (fragCoord - cPix) / cs + cPix / u_triPx;
  // Shear so columns slant — produces triangular tiling rather than squares.
  p.x += p.y * 0.5;
  vec2 cell = floor(p);
  vec2 local = fract(p);

  // Upper-left vs lower-right triangle of the rhombus.
  float tri = (local.x + local.y < 1.0) ? 0.0 : 1.0;

  // Stable per-triangle id: hash the cell + the triangle half, seed-mixed.
  float triId = hash21(cell + vec2(tri * 0.5, 0.0) + u_seed * 313.7) * 7.0;

  // Colour cycles through the ramp driven by sin(phase + triId). phase is an
  // angle (sawtooth 0..2π) so the shimmer loops seamlessly.
  float t = (u_colorIndex + triId + u_shimmer * 3.5 * sin(u_phase + triId)) / 7.0;

  outColor = vec4(rampColor(t), 1.0);
}
