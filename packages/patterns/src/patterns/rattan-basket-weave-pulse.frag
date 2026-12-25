// u_timeSec is available (lib/uniforms.glsl) but MUST NOT be used for motion — motion comes from the host-resolved phase uniform.
// =============================================================================
//   rattan-basket-weave-pulse — basket weave with pulsing blocks (animated)
//   Structure epic pgen#2956, sub pgen#2970 — family textiles-weaves
// =============================================================================
//
//   User-source half. Loader prepends standard lib chunks — DO NOT redeclare.
//   patternFragCoord() gives pixel-space coords. NO TIME MATH — motion comes
//   from host-resolved u_weavePulse.
//
//   CPU/GPU PARITY: u_modActive == 0.0 branch byte-matches CPU generate(). At
//   weavePulse=0 the CPU pulse factor is exactly 1.0 (cos(0)=1), so the static
//   branch hard-codes shade=1.0 to match the un-pulsed weave.

uniform float u_blocks;
uniform float u_weavePulse;
uniform float u_strandGap;

const float RBW_TWO_PI = 6.28318530717958647692;

void main() {
  vec2 fragCoord = patternFragCoord();
  float shortEdge = min(u_resolution.x, u_resolution.y);
  float u = fragCoord.x / shortEdge;
  float v = fragCoord.y / shortEdge;

  float bx = floor(u * u_blocks);
  float by = floor(v * u_blocks);
  float over = mod(bx + by, 2.0); // 0 = over block, 1 = under block

  float fu = u * u_blocks - bx;
  float fv = v * u_blocks - by;
  float inGap = (fu < u_strandGap || fv < u_strandGap) ? 1.0 : 0.0;

  float baseBucket = over < 0.5 ? 1.0 : 2.0;
  float bucketF = inGap > 0.5 ? 0.0 : baseBucket;
  int bucket = int(mod(bucketF, float(PALETTE_SIZE)));
  bucket = clamp(bucket, 0, PALETTE_SIZE - 1);
  vec3 col = paletteRGB(bucket);

  float shade;
  if (u_modActive == 0.0) {
    // Static branch — un-pulsed weave (shade=1), must match CPU generate().
    shade = 1.0;
  } else {
    // Animated branch — over/under blocks pulse in anti-phase.
    float pulse = 0.65 + 0.35 * cos(u_weavePulse * RBW_TWO_PI);
    shade = inGap > 0.5 ? 1.0 : (over < 0.5 ? pulse : 2.0 - pulse);
  }

  outColor = vec4(col * shade, 1.0);
}