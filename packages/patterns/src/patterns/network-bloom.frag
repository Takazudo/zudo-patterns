// =============================================================================
//   network-bloom — network nodes blooming outward in rings (animated)
//   Batch 196 — circuits-networks (epic pgen#2960, Wave 6)
// =============================================================================
//
//   User-source half of the assembled shader. Standard lib chunks are prepended
//   by the loader — DO NOT redeclare. NO TIME MATH — motion is host-resolved via
//   u_bloomPhase. When u_modActive == 0.0 the GPU output matches CPU generate()
//   pixel-for-pixel (same node/ring math, same hard floor() bucketing).
//
//   Uniform list MUST match buildUniforms() return order in the .ts.
//
//   Standard uniforms (from lib/uniforms.glsl): u_resolution, u_seed,
//   u_palette[24], v_uv, outColor, u_modActive. u_timeSec is available but MUST
//   NOT be used for motion — this shader contains no time math.

uniform float u_cell;       // node spacing px = BASE_CELL / granularity
uniform float u_bloomPhase; // host-resolved outward bloom (neutral 0)
uniform float u_maxRadius;  // max node radius as fraction of cell
uniform float u_ringScale;  // ring bands per cell-width

void main() {
  vec2 fragCoord = patternFragCoord();

  float gx = fragCoord.x / u_cell;
  float gy = fragCoord.y / u_cell;
  float fx = gx - floor(gx) - 0.5;
  float fy = gy - floor(gy) - 0.5;
  float dNode = sqrt(fx * fx + fy * fy);

  vec2 ctr = u_resolution * 0.5;
  float dCx = (fragCoord.x - ctr.x) / u_cell;
  float dCy = (fragCoord.y - ctr.y) / u_cell;
  float ringD = sqrt(dCx * dCx + dCy * dCy) * u_ringScale;
  float band = ringD - u_bloomPhase;
  float env = band - floor(band);
  float gateRadius = u_maxRadius * env;

  vec3 rgb = paletteRGB(0); // background

  if (dNode < gateRadius) {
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
      rgb = mix(paletteRGB(c0), paletteRGB(c1), env);
    }
  }

  outColor = vec4(rgb, 1.0);
}
