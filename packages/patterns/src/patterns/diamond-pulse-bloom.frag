// =============================================================================
//   diamond-pulse-bloom — pulsing concentric diamond rings (animated)
//   Basics Wave 1 epic pgen#2934, batch-146 (triangles-diamonds)
// =============================================================================
//
//   Loader prepends standard lib chunks — DO NOT redeclare. patternFragCoord()
//   gives pixel coords. NO TIME MATH — motion from host-resolved u_pulsePhase.
//   u_timeSec must NOT be used.
//
//   CPU/GPU PARITY: when u_modActive == 0.0 the GPU output matches CPU
//   generate() pixel-for-pixel — same L1 distance, same hard floor() bucket.
//
//   Uniform list MUST match buildUniforms()'s return in diamond-pulse-bloom.ts.

uniform float u_ringScale;   // ringCount / granularity — rings across short edge
uniform float u_pulsePhase;  // host-resolved ring scroll; neutral = 0

void main() {
  vec2 fragCoord = patternFragCoord();

  float shortEdge = min(u_resolution.x, u_resolution.y);
  vec2 c = u_resolution * 0.5;
  float nx = (fragCoord.x - c.x) / shortEdge;
  float ny = (fragCoord.y - c.y) / shortEdge;

  // L1 (diamond) distance from center.
  float dist = (abs(nx) + abs(ny)) * u_ringScale;

  float band = dist + u_pulsePhase;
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
