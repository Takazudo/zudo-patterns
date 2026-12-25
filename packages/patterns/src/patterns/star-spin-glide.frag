// =============================================================================
//   star-spin-glide — radial starburst wedges that glide around the center
//   GLSL Animated Patterns — crosses-stars-icons batch (basic-150, pgen#2934)
// =============================================================================
//
//   Standard lib chunks prepended by the loader — DO NOT redeclare.
//   NO TIME MATH — the rotation arrives via host-resolved u_glide.
//   CPU/GPU PARITY: u_modActive == 0.0 must match CPU generate() pixel-for-pixel.

uniform float u_wedges;    // angular wedge count = baseWedges * granularity
uniform float u_glide;     // host-resolved glide phase -1..1 (motion carrier)
uniform float u_fgIndex;   // fg index for the lit rays (0..6)

const float TAU = 6.2831853;

void main() {
  vec2 fragCoord = patternFragCoord();

  vec2 c = u_resolution * 0.5;
  float dx = fragCoord.x - c.x;
  float dy = fragCoord.y - c.y;
  float ang = atan(dy, dx) / TAU;
  float rot = ang + u_glide;
  float band = rot * u_wedges;
  float wedge = floor(band);

  float parity = mod(wedge, 2.0);
  if (parity < 0.0) parity += 2.0;
  int litIdx = clamp(int(u_fgIndex) + 1, 0, PALETTE_SIZE - 1);
  int idx = (parity < 0.5) ? litIdx : 0;

  vec3 rgb;
  if (u_modActive == 0.0) {
    rgb = paletteRGB(idx);
  } else {
    rgb = paletteRGB(idx);
  }

  outColor = vec4(rgb, 1.0);
}
