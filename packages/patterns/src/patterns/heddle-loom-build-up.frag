// u_timeSec is available (lib/uniforms.glsl) but MUST NOT be used for motion — motion comes from the host-resolved phase uniform.
// =============================================================================
//   heddle-loom-build-up — cloth woven row-by-row up a loom (animated)
//   Structure epic pgen#2956, sub pgen#2970 — family textiles-weaves
// =============================================================================
//
//   User-source half. Loader prepends standard lib chunks — DO NOT redeclare.
//   patternFragCoord() gives pixel-space coords. NO TIME MATH — motion comes
//   from host-resolved u_buildUp.
//
//   CPU/GPU PARITY: u_modActive == 0.0 branch byte-matches CPU generate().

uniform float u_cells;
uniform float u_buildUp;
uniform float u_warpWidth;

void main() {
  vec2 fragCoord = patternFragCoord();
  float shortEdge = min(u_resolution.x, u_resolution.y);
  float u = fragCoord.x / shortEdge;
  float v = fragCoord.y / shortEdge;

  float woven = v > (1.0 - u_buildUp) ? 1.0 : 0.0;

  float cx = floor(u * u_cells);
  float cy = floor(v * u_cells);
  float over = mod(cx + cy, 2.0);
  float wovenBucket = over < 0.5 ? 1.0 : 2.0;

  float fu = u * u_cells - cx;
  float onWarp = abs(fu - 0.5) < (u_warpWidth * 0.5) ? 1.0 : 0.0;
  float warpBucket = onWarp > 0.5 ? 3.0 : 0.0;

  vec3 rgb;
  if (u_modActive == 0.0) {
    // Static branch — hard build-line test, must match CPU generate() exactly.
    float bucketF = woven > 0.5 ? wovenBucket : warpBucket;
    int bucket = int(mod(bucketF, float(PALETTE_SIZE)));
    bucket = clamp(bucket, 0, PALETTE_SIZE - 1);
    rgb = paletteRGB(bucket);
  } else {
    // Animated branch — soft crossfade at the build line for a smoother raise.
    float band = smoothstep(1.0 - u_buildUp - 0.04, 1.0 - u_buildUp + 0.04, v);
    int wb = clamp(int(mod(wovenBucket, float(PALETTE_SIZE))), 0, PALETTE_SIZE - 1);
    int rb = clamp(int(mod(warpBucket, float(PALETTE_SIZE))), 0, PALETTE_SIZE - 1);
    rgb = mix(paletteRGB(rb), paletteRGB(wb), band);
  }

  outColor = vec4(rgb, 1.0);
}