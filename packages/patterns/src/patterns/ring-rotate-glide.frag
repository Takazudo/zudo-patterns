// =============================================================================
//   ring-rotate-glide — center rings crossed by wedge spokes that glide round
//   GLSL Animated Patterns — circles-rings batch (basic-149, pgen#2934)
// =============================================================================
//
//   Standard lib chunks prepended by the loader — DO NOT redeclare.
//   NO TIME MATH — the rotation arrives via host-resolved u_rotate.
//   CPU/GPU PARITY: u_modActive == 0.0 must match CPU generate() pixel-for-pixel.

uniform float u_cellScale;   // px per ring = BASE_CELL * granularity
uniform float u_rotate;      // host-resolved rotate phase -1..1
uniform float u_spokeCount;  // angular wedge count
uniform float u_fgIndex;     // fg index for spoke color (0..6)

const float TWO_PI = 6.28318548; // == Math.fround(2*PI), keeps CPU/GPU parity

void main() {
  vec2 fragCoord = patternFragCoord();

  vec2 c = u_resolution * 0.5;
  float dx = fragCoord.x - c.x;
  float dy = fragCoord.y - c.y;
  float dist = sqrt(dx * dx + dy * dy);
  float ring = floor(dist / u_cellScale);

  float ang = (atan(dy, dx) / TWO_PI) + u_rotate;
  float wedge = floor((ang - floor(ang)) * u_spokeCount);

  float parity = mod(ring + wedge, 2.0);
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
