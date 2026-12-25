// u_timeSec is available (lib/uniforms.glsl) but MUST NOT be used for motion — motion comes from the host-resolved phase uniform.
// =============================================================================
//   tess-swirl-twist-vortex — swirling vortex tessellation (animated)
//   Structure Patterns +20 epic pgen#2956, sub pgen#2962
// =============================================================================
//   User-source half. Std lib chunks prepended by the loader — do NOT redeclare
//   u_resolution/u_seed/u_palette/u_modActive/v_uv/outColor. patternFragCoord()
//   from the transform chunk. NO TIME MATH — motion via host-resolved u_twistPhase.
//   u_modActive == 0.0 → hard floor() bucketing, byte-matches CPU generate().

uniform float u_tileSize;
uniform float u_twistPhase;
uniform float u_twistAmount;
uniform float u_arms;

const float VX_TWO_PI = 6.28318530717958647692;

void main() {
  vec2 fragCoord = patternFragCoord();

  float tx = (floor(fragCoord.x / u_tileSize) + 0.5) * u_tileSize;
  float ty = (floor(fragCoord.y / u_tileSize) + 0.5) * u_tileSize;

  float cx = u_resolution.x * 0.5;
  float cy = u_resolution.y * 0.5;

  float dx = tx - cx;
  float dy = ty - cy;
  float angle = atan(dy, dx);
  float rTiles = sqrt(dx * dx + dy * dy) / u_tileSize;

  float a01 = angle / VX_TWO_PI + 0.5;
  float swirl = (a01 + rTiles * u_twistAmount + u_twistPhase) * u_arms;
  float bucketF = floor(swirl);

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
    rgb = mix(paletteRGB(i0), paletteRGB(i1), fract(swirl));
  }

  outColor = vec4(rgb, 1.0);
}