// u_timeSec is available (lib/uniforms.glsl) but MUST NOT be used for motion — motion comes from the host-resolved phase uniform.
// =============================================================================
//   tess-pulse-breathing-tiles — breathing-scale square tessellation (animated)
//   Structure Patterns +20 epic pgen#2956, sub pgen#2962
// =============================================================================
//   User-source half. Std lib chunks prepended by the loader — do NOT redeclare
//   u_resolution/u_seed/u_palette/u_modActive/v_uv/outColor. patternFragCoord()
//   from the transform chunk. NO TIME MATH — motion via host-resolved u_breathePhase.
//   Motion here is geometric (the tile edge moves), so both u_modActive branches
//   share the same hard bucketing; the u_modActive == 0.0 branch byte-matches CPU.

uniform float u_tileSize;
uniform float u_breathePhase;
uniform float u_tileFill;

int tileBucket(float tx, float ty, float cheb, float halfFill) {
  if (cheb < halfFill) {
    float raw = tx + ty * 3.0 + 1.0;
    int b = int(mod(raw, float(PALETTE_SIZE)));
    b = clamp(b, 0, PALETTE_SIZE - 1);
    if (b == 0) b = 1;
    return b;
  }
  return 0;
}

void main() {
  vec2 fragCoord = patternFragCoord();

  float tx = floor(fragCoord.x / u_tileSize);
  float ty = floor(fragCoord.y / u_tileSize);

  float lx = mod(fragCoord.x, u_tileSize) / u_tileSize - 0.5;
  float ly = mod(fragCoord.y, u_tileSize) / u_tileSize - 0.5;
  float cheb = max(abs(lx), abs(ly));

  float halfFill = u_tileFill + u_breathePhase;

  vec3 rgb;
  if (u_modActive == 0.0) {
    rgb = paletteRGB(tileBucket(tx, ty, cheb, halfFill));
  } else {
    rgb = paletteRGB(tileBucket(tx, ty, cheb, halfFill));
  }

  outColor = vec4(rgb, 1.0);
}