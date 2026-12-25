// =============================================================================
//   dataflow-sweep — node grid swept by a rotating dataflow arm (animated)
//   Batch 196 — circuits-networks (epic pgen#2960, Wave 6)
// =============================================================================
//
//   User-source half of the assembled shader. Standard lib chunks are prepended
//   by the loader — DO NOT redeclare. NO TIME MATH — motion is host-resolved via
//   u_sweepPhase. When u_modActive == 0.0 the GPU output matches CPU generate()
//   pixel-for-pixel (same node/angle math, same hard floor() bucketing).
//
//   Uniform list MUST match buildUniforms() return order in the .ts.
//
//   Standard uniforms (from lib/uniforms.glsl): u_resolution, u_seed,
//   u_palette[24], v_uv, outColor, u_modActive. u_timeSec is available but MUST
//   NOT be used for motion — this shader contains no time math.

uniform float u_cell;       // node spacing px = BASE_CELL / granularity
uniform float u_sweepPhase; // host-resolved radar sweep (neutral 0)
uniform float u_nodeRadius; // node radius as fraction of cell
uniform float u_sectors;    // angular sectors the sweep is quantized into

const float DS_TWO_PI = 6.28318530717958647692;

void main() {
  vec2 fragCoord = patternFragCoord();

  float gx = fragCoord.x / u_cell;
  float gy = fragCoord.y / u_cell;
  float fx = gx - floor(gx) - 0.5;
  float fy = gy - floor(gy) - 0.5;
  float dNode = sqrt(fx * fx + fy * fy);

  vec3 rgb = paletteRGB(0); // background

  if (dNode < u_nodeRadius) {
    vec2 ctr = u_resolution * 0.5;
    float angle = atan(fragCoord.y - ctr.y, fragCoord.x - ctr.x);
    float ang01 = angle / DS_TWO_PI + 0.5;
    float band = ang01 * u_sectors - u_sweepPhase;
    float bucketF = floor(band);

    if (u_modActive == 0.0) {
      int bucket = int(mod(bucketF, float(PALETTE_SIZE)));
      bucket = clamp(bucket, 0, PALETTE_SIZE - 1);
      int ci = int(mod(float(bucket), 7.0)) + 1;
      rgb = paletteRGB(ci);
    } else {
      int b0 = int(mod(bucketF, float(PALETTE_SIZE)));
      int b1 = int(mod(bucketF + 1.0, float(PALETTE_SIZE)));
      int c0 = int(mod(float(b0), 7.0)) + 1;
      int c1 = int(mod(float(b1), 7.0)) + 1;
      rgb = mix(paletteRGB(c0), paletteRGB(c1), fract(band));
    }
  }

  outColor = vec4(rgb, 1.0);
}
