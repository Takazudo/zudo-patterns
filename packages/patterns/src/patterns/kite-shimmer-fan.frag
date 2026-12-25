// =============================================================================
//   kite-shimmer-fan — fanning kite-shape shimmer (animated)
//   Basics Wave 1 epic pgen#2934, batch-146 (triangles-diamonds)
// =============================================================================
//
//   Loader prepends standard lib chunks — DO NOT redeclare. patternFragCoord()
//   gives pixel coords. NO TIME MATH — motion from host-resolved u_fanPhase.
//   u_timeSec must NOT be used.
//
//   CPU/GPU PARITY: when u_modActive == 0.0 the GPU output matches CPU
//   generate() pixel-for-pixel — same kite metric, same hard floor() bucket.
//
//   Uniform list MUST match buildUniforms()'s return in kite-shimmer-fan.ts.

uniform float u_cellScale;   // cellCount / granularity — kites across short edge
uniform float u_fanPhase;    // host-resolved band scroll; neutral = 0
uniform float u_kiteSkew;    // lower-half stretch (1 = diamond)
uniform float u_fanStep;     // band shift per left/right kite facet

void main() {
  vec2 fragCoord = patternFragCoord();

  float shortEdge = min(u_resolution.x, u_resolution.y);
  float ux = (fragCoord.x / shortEdge) * u_cellScale;
  float uy = (fragCoord.y / shortEdge) * u_cellScale;

  float cellX = floor(ux);
  float cellY = floor(uy);
  float lx = ux - cellX - 0.5;
  float ly = uy - cellY - 0.5;

  // Asymmetric (kite) vertical weight: stretch the lower half.
  float wy = (ly > 0.0) ? ly / u_kiteSkew : ly;
  float ring = floor((abs(lx) + abs(wy)) * 4.0);
  float facet = (lx > 0.0) ? 1.0 : 0.0;

  float band = cellX + cellY + ring + facet * u_fanStep + u_fanPhase;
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
