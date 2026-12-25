// =============================================================================
//   tessellation-morph-flow — morphing sheared triangle tessellation (animated)
//   Basics Wave 1 epic pgen#2934, batch-146 (triangles-diamonds)
// =============================================================================
//
//   Loader prepends standard lib chunks — DO NOT redeclare. patternFragCoord()
//   gives pixel coords. NO TIME MATH — motion from host-resolved u_morphPhase.
//   u_timeSec must NOT be used.
//
//   CPU/GPU PARITY: when u_modActive == 0.0 the GPU output matches CPU
//   generate() pixel-for-pixel — same shear/split, same hard floor() bucket.
//
//   Uniform list MUST match buildUniforms()'s return in tessellation-morph-flow.ts.

uniform float u_cellScale;   // cellCount / granularity — triangles across short edge
uniform float u_morphPhase;  // host-resolved lattice band scroll; neutral = 0
uniform float u_shear;       // lattice shear (tessellation slant)
uniform float u_triStep;     // band shift per upper/lower triangle half

void main() {
  vec2 fragCoord = patternFragCoord();

  float shortEdge = min(u_resolution.x, u_resolution.y);
  float uy = (fragCoord.y / shortEdge) * u_cellScale;
  float ux = (fragCoord.x / shortEdge) * u_cellScale;
  // Shear columns to slant the lattice into a triangular tessellation.
  ux += uy * u_shear;

  float cellX = floor(ux);
  float cellY = floor(uy);
  float lx = ux - cellX;
  float ly = uy - cellY;

  // Upper-left vs lower-right triangle of the rhombus.
  float tri = (lx + ly < 1.0) ? 0.0 : 1.0;

  float band = cellX + cellY + tri * u_triStep + u_morphPhase;
  float bucketF = floor(band);

  vec3 rgb;
  if (u_modActive == 0.0) {
    int bucket = int(mod(bucketF, float(PALETTE_SIZE)));
    bucket = clamp(bucket, 0, PALETTE_SIZE - 1);
    rgb = paletteRGB(bucket);
  } else {
    int i0 = int(mod(bucketF, float(PALETTE_SIZE)));
    int i1 = int(mod(bucketF + 1.0, float(PALETTE_SIZE)));
    i0 = clamp(i0, 0, PALETTE_SIZE - 1);
    i1 = clamp(i1, 0, PALETTE_SIZE - 1);
    rgb = mix(paletteRGB(i0), paletteRGB(i1), fract(band));
  }

  outColor = vec4(rgb, 1.0);
}
