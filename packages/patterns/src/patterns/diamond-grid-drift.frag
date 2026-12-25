// =============================================================================
//   diamond-grid-drift — diagonally drifting faceted diamond grid (animated)
//   Basics Wave 1 epic pgen#2934, batch-146 (triangles-diamonds)
// =============================================================================
//
//   Loader prepends standard lib chunks — DO NOT redeclare. patternFragCoord()
//   gives pixel coords. NO TIME MATH — motion from host-resolved u_driftPhase.
//   u_timeSec must NOT be used.
//
//   CPU/GPU PARITY: when u_modActive == 0.0 the GPU output matches CPU
//   generate() pixel-for-pixel — same facet split, same hard floor() bucket.
//
//   Uniform list MUST match buildUniforms()'s return in diamond-grid-drift.ts.

uniform float u_cellScale;   // cellCount / granularity — diamonds across short edge
uniform float u_driftPhase;  // host-resolved diagonal band scroll; neutral = 0
uniform float u_facetStep;   // band shift per inner-quadrant facet

void main() {
  vec2 fragCoord = patternFragCoord();

  float shortEdge = min(u_resolution.x, u_resolution.y);
  float ux = (fragCoord.x / shortEdge) * u_cellScale;
  float uy = (fragCoord.y / shortEdge) * u_cellScale;

  float cellX = floor(ux);
  float cellY = floor(uy);
  float lx = ux - cellX - 0.5;
  float ly = uy - cellY - 0.5;

  // Inner-quadrant facet: 0=top,1=right,2=bottom,3=left. Mirrors the .ts chain.
  float facet;
  if (abs(lx) > abs(ly)) {
    facet = (lx > 0.0) ? 1.0 : 3.0;
  } else {
    facet = (ly > 0.0) ? 2.0 : 0.0;
  }

  float band = cellX + cellY + facet * u_facetStep + u_driftPhase;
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
