// =============================================================================
//   data-packet-travel — data packets streaming along bus lanes (animated)
//   Batch 196 — circuits-networks (epic pgen#2960, Wave 6)
// =============================================================================
//
//   User-source half of the assembled shader. Standard lib chunks are prepended
//   by the loader — DO NOT redeclare. NO TIME MATH — motion is host-resolved via
//   u_travelPhase. When u_modActive == 0.0 the GPU output matches CPU generate()
//   pixel-for-pixel (same lane math, same hard floor() bucketing).
//
//   Uniform list MUST match buildUniforms() return order in the .ts.
//
//   Standard uniforms (from lib/uniforms.glsl): u_resolution, u_seed,
//   u_palette[24], v_uv, outColor, u_modActive. u_timeSec is available but MUST
//   NOT be used for motion — this shader contains no time math.

uniform float u_lane;        // lane height px = BASE_LANE / granularity
uniform float u_travelPhase; // host-resolved packet scroll (neutral 0)
uniform float u_packetFill;  // packet length as fraction of packet-period
uniform float u_laneFill;    // lane strip height as fraction of lane

void main() {
  vec2 fragCoord = patternFragCoord();

  float laneF = fragCoord.y / u_lane;
  float laneIdx = floor(laneF);
  float fy = laneF - laneIdx;
  bool inLane = abs(fy - 0.5) < u_laneFill * 0.5;

  vec3 rgb = paletteRGB(0); // background

  if (inLane) {
    // Even lanes travel +phase, odd lanes -phase (counter-flowing bus).
    float dir = mod(laneIdx, 2.0) == 0.0 ? 1.0 : -1.0;
    float px = fragCoord.x / u_lane - dir * u_travelPhase;
    float cell = floor(px);
    float fpx = px - cell;

    if (fpx < u_packetFill) {
      float bucketF = cell;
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
        rgb = mix(paletteRGB(c0), paletteRGB(c1), fract(px));
      }
    }
  }

  outColor = vec4(rgb, 1.0);
}
