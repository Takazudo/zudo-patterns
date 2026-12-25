// =============================================================================
//   mesh-signal-ripple — diamond mesh swept by a signal ripple (animated)
//   Batch 196 — circuits-networks (epic pgen#2960, Wave 6)
// =============================================================================
//
//   User-source half of the assembled shader. Standard lib chunks are prepended
//   by the loader — DO NOT redeclare. NO TIME MATH — motion is host-resolved via
//   u_ripplePhase. When u_modActive == 0.0 the GPU output matches CPU generate()
//   pixel-for-pixel (same mesh math, same hard floor() bucketing).
//
//   Uniform list MUST match buildUniforms() return order in the .ts.
//
//   Standard uniforms (from lib/uniforms.glsl): u_resolution, u_seed,
//   u_palette[24], v_uv, outColor, u_modActive. u_timeSec is available but MUST
//   NOT be used for motion — this shader contains no time math.

uniform float u_cell;        // diamond half-diagonal px = BASE_CELL / granularity
uniform float u_ripplePhase; // host-resolved signal sweep (neutral 0)
uniform float u_edgeWidth;   // mesh edge thickness as fraction of cell
uniform float u_rippleBands; // ripple bands per cell along direction

void main() {
  vec2 fragCoord = patternFragCoord();

  float u = (fragCoord.x + fragCoord.y) / u_cell;
  float v = (fragCoord.x - fragCoord.y) / u_cell;
  float fu = u - floor(u) - 0.5;
  float fv = v - floor(v) - 0.5;
  float edgeDist = min(abs(fu), abs(fv));

  vec3 rgb = paletteRGB(0); // background

  if (edgeDist < u_edgeWidth * 0.5) {
    float proj = u * u_rippleBands;
    float band = proj - u_ripplePhase;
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
