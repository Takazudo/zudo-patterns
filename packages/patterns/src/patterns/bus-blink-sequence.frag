// =============================================================================
//   bus-blink-sequence — vertical bus columns blinking in sequence (animated)
//   Batch 196 — circuits-networks (epic pgen#2960, Wave 6)
// =============================================================================
//
//   User-source half of the assembled shader. Standard lib chunks are prepended
//   by the loader — DO NOT redeclare. NO TIME MATH — motion is host-resolved via
//   u_blinkPhase. When u_modActive == 0.0 the GPU output matches CPU generate()
//   pixel-for-pixel (same segment grid, same hard floor() bucketing).
//
//   Uniform list MUST match buildUniforms() return order in the .ts.
//
//   Standard uniforms (from lib/uniforms.glsl): u_resolution, u_seed,
//   u_palette[24], v_uv, outColor, u_modActive. u_timeSec is available but MUST
//   NOT be used for motion — this shader contains no time math.

uniform float u_cell;       // segment size px = BASE_CELL / granularity
uniform float u_blinkPhase; // host-resolved sequencer march (neutral 0)
uniform float u_segGap;     // gap between segments as fraction of cell
uniform float u_skew;       // rows-per-column diagonal sequence skew

void main() {
  vec2 fragCoord = patternFragCoord();

  float colF = fragCoord.x / u_cell;
  float rowF = fragCoord.y / u_cell;
  float colIdx = floor(colF);
  float rowIdx = floor(rowF);
  float fx = colF - colIdx;
  float fy = rowF - rowIdx;

  bool inSeg =
    fx > u_segGap * 0.5 &&
    fx < 1.0 - u_segGap * 0.5 &&
    fy > u_segGap * 0.5 &&
    fy < 1.0 - u_segGap * 0.5;

  vec3 rgb = paletteRGB(0); // background

  if (inSeg) {
    float band = colIdx + rowIdx * u_skew - u_blinkPhase;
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
