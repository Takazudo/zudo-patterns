// u_timeSec is available (lib/uniforms.glsl) but MUST NOT be used for motion — motion comes from the host-resolved phase uniform.
// =============================================================================
//   tess-spectral-hue-cycle — synchronized hue-cycling tessellation (animated)
//   Structure Patterns +20 epic pgen#2956, sub pgen#2962
// =============================================================================
//   User-source half. Std lib chunks prepended by the loader — do NOT redeclare
//   u_resolution/u_seed/u_palette/u_modActive/v_uv/outColor. patternFragCoord()
//   from the transform chunk. NO TIME MATH — motion via host-resolved u_huePhase.
//   u_modActive == 0.0 → hard floor() bucketing, byte-matches CPU generate().

uniform float u_tileSize;
uniform float u_huePhase;
uniform float u_brickOffset;

void main() {
  vec2 fragCoord = patternFragCoord();

  float ty = floor(fragCoord.y / u_tileSize);
  float shift = mod(ty, 2.0) * u_brickOffset * u_tileSize;
  float tx = floor((fragCoord.x + shift) / u_tileSize);

  float baseRaw = tx * 3.0 + ty * 5.0;

  vec3 rgb;
  if (u_modActive == 0.0) {
    float raw = baseRaw + floor(u_huePhase);
    int bucket = int(mod(raw, float(PALETTE_SIZE)));
    bucket = clamp(bucket, 0, PALETTE_SIZE - 1);
    rgb = paletteRGB(bucket);
  } else {
    float raw = baseRaw + u_huePhase;
    float bucketF = floor(raw);
    int i0 = int(mod(bucketF, float(PALETTE_SIZE)));
    int i1 = int(mod(bucketF + 1.0, float(PALETTE_SIZE)));
    i0 = clamp(i0, 0, PALETTE_SIZE - 1);
    i1 = clamp(i1, 0, PALETTE_SIZE - 1);
    rgb = mix(paletteRGB(i0), paletteRGB(i1), fract(raw));
  }

  outColor = vec4(rgb, 1.0);
}