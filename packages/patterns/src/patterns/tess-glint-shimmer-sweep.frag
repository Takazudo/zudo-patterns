// u_timeSec is available (lib/uniforms.glsl) but MUST NOT be used for motion — motion comes from the host-resolved phase uniform.
// =============================================================================
//   tess-glint-shimmer-sweep — shimmer-sweep tessellation (animated)
//   Structure Patterns +20 epic pgen#2956, sub pgen#2962
// =============================================================================
//   User-source half. Std lib chunks prepended by the loader — do NOT redeclare
//   u_resolution/u_seed/u_palette/u_modActive/v_uv/outColor. patternFragCoord()
//   from the transform chunk. NO TIME MATH — motion via host-resolved u_shimmerPhase.
//   Motion is pure brightness, so both u_modActive branches share identical math;
//   the u_modActive == 0.0 branch byte-matches CPU generate().

uniform float u_tileSize;
uniform float u_shimmerPhase;
uniform float u_shimmerStrength;

void main() {
  vec2 fragCoord = patternFragCoord();

  float tx = floor(fragCoord.x / u_tileSize);
  float ty = floor(fragCoord.y / u_tileSize);

  float raw = tx * 2.0 + ty * 5.0;
  int bucket = int(mod(raw, float(PALETTE_SIZE)));
  bucket = clamp(bucket, 0, PALETTE_SIZE - 1);
  vec3 base = paletteRGB(bucket);

  float d = (tx + ty) * 0.18 - u_shimmerPhase;
  float tri = 1.0 - 2.0 * abs(d - floor(d) - 0.5);
  float glint = u_shimmerStrength * tri * tri;

  vec3 rgb;
  if (u_modActive == 0.0) {
    rgb = base + (vec3(1.0) - base) * glint;
  } else {
    rgb = base + (vec3(1.0) - base) * glint;
  }

  outColor = vec4(rgb, 1.0);
}