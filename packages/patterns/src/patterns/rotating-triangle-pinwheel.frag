// =============================================================================
//   rotating-triangle-pinwheel — spinning angular triangle wedges (animated)
//   Basics Wave 1 epic pgen#2934, batch-146 (triangles-diamonds)
// =============================================================================
//
//   Loader prepends standard lib chunks — DO NOT redeclare. patternFragCoord()
//   gives pixel coords. NO TIME MATH — motion from host-resolved u_spinPhase.
//   u_timeSec must NOT be used.
//
//   CPU/GPU PARITY: when u_modActive == 0.0 the GPU output matches CPU
//   generate() pixel-for-pixel — same polar split, same hard floor() bucket.
//
//   Uniform list MUST match buildUniforms()'s return in rotating-triangle-pinwheel.ts.

uniform float u_sectors;      // number of angular triangle wedges
uniform float u_radiusScale;  // radiusBands / granularity — concentric rings
uniform float u_spinPhase;    // host-resolved wedge rotation; neutral = 0

const float RTP_TWO_PI = 6.28318530717958647692;

void main() {
  vec2 fragCoord = patternFragCoord();

  float shortEdge = min(u_resolution.x, u_resolution.y);
  vec2 c = u_resolution * 0.5;
  float nx = (fragCoord.x - c.x) / shortEdge;
  float ny = (fragCoord.y - c.y) / shortEdge;

  float ang01 = atan(ny, nx) / RTP_TWO_PI + 0.5;
  float radius = sqrt(nx * nx + ny * ny);

  float wedge = floor(ang01 * u_sectors);
  float ring = floor(radius * u_radiusScale);

  float band = wedge + ring + u_spinPhase;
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
