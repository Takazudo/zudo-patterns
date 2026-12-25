// u_timeSec is available (lib/uniforms.glsl) but MUST NOT be used for motion — motion comes from the host-resolved phase uniform.
// =============================================================================
//   tess-phason-flip-shuffle — phason-flip rhombus tessellation (animated)
//   Structure Patterns +20 epic pgen#2956, sub pgen#2962
// =============================================================================
//   User-source half. Std lib chunks prepended by the loader — do NOT redeclare
//   u_resolution/u_seed/u_palette/u_modActive/v_uv/outColor. patternFragCoord()
//   from the transform chunk. NO TIME MATH — motion via host-resolved u_flipPhase.
//   Flip state is discrete; both u_modActive branches share identical math and
//   the u_modActive == 0.0 branch byte-matches CPU generate().

uniform float u_tileSize;
uniform float u_flipPhase;
uniform float u_flipSpread;

int flipBucket(float tx, float ty) {
  float baseRaw = tx + ty * 2.0;
  int base = int(mod(baseRaw, float(PALETTE_SIZE)));

  float wave = (tx + ty) * 0.2 - u_flipPhase;
  float flipped = (wave - floor(wave) < 0.5) ? 0.0 : 1.0;

  float raw = float(base) + flipped * u_flipSpread;
  int bucket = int(mod(raw, float(PALETTE_SIZE)));
  bucket = clamp(bucket, 0, PALETTE_SIZE - 1);
  return bucket;
}

void main() {
  vec2 fragCoord = patternFragCoord();

  float tx = floor(fragCoord.x / u_tileSize);
  float ty = floor(fragCoord.y / u_tileSize);

  vec3 rgb;
  if (u_modActive == 0.0) {
    rgb = paletteRGB(flipBucket(tx, ty));
  } else {
    rgb = paletteRGB(flipBucket(tx, ty));
  }

  outColor = vec4(rgb, 1.0);
}