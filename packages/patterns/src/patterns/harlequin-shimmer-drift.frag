// =============================================================================
//   harlequin-shimmer-drift — drifting harlequin diamond grid (animated)
//   Basics Wave 1 epic pgen#2934, batch-146 (triangles-diamonds)
// =============================================================================
//
//   Loader prepends standard lib chunks — DO NOT redeclare. patternFragCoord()
//   gives pixel coords. NO TIME MATH — motion from host-resolved u_driftPhase.
//   u_timeSec must NOT be used.
//
//   CPU/GPU PARITY: when u_modActive == 0.0 the GPU output matches CPU
//   generate() pixel-for-pixel — same diamond coords, same hard floor() bucket.
//
//   Uniform list MUST match buildUniforms()'s return in harlequin-shimmer-drift.ts.

uniform float u_cellScale;   // cellCount / granularity — diamonds across short edge
uniform float u_driftPhase;  // host-resolved band scroll; neutral = 0
uniform float u_aspect;      // diamond aspect ratio (taller vs squat)

void main() {
  vec2 fragCoord = patternFragCoord();

  float shortEdge = min(u_resolution.x, u_resolution.y);
  float ux = (fragCoord.x / shortEdge) * u_cellScale;
  float uy = (fragCoord.y / shortEdge) * u_cellScale * u_aspect;

  // Diamond (rotated 45°) lattice indices.
  float du = ux + uy;
  float dv = ux - uy;
  float cellU = floor(du);
  float cellV = floor(dv);

  float band = cellU + cellV + u_driftPhase;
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
