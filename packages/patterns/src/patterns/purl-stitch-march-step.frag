// u_timeSec is available (lib/uniforms.glsl) but MUST NOT be used for motion — motion comes from the host-resolved phase uniform.
// =============================================================================
//   purl-stitch-march-step — knit V-stitch grid, marching active row (animated)
//   Structure epic pgen#2956, sub pgen#2970 — family textiles-weaves
// =============================================================================
//
//   User-source half. Loader prepends standard lib chunks — DO NOT redeclare.
//   patternFragCoord() gives pixel-space coords. NO TIME MATH — motion comes
//   from host-resolved u_stitchMarch.
//
//   CPU/GPU PARITY: u_modActive == 0.0 branch byte-matches CPU generate().

uniform float u_rows;
uniform float u_stitchMarch;
uniform float u_stitchSharp;

void main() {
  vec2 fragCoord = patternFragCoord();
  float shortEdge = min(u_resolution.x, u_resolution.y);
  float u = fragCoord.x / shortEdge;
  float v = fragCoord.y / shortEdge;

  float rowCoord = v * u_rows;
  float row = floor(rowCoord);
  float fy = rowCoord - row;

  float colCoord = u * u_rows;
  float fx = colCoord - floor(colCoord);

  float arm = abs(fx - 0.5) * 2.0;
  float onArm = abs(fy - arm) < u_stitchSharp ? 1.0 : 0.0;
  float baseBucket = onArm > 0.5 ? 1.0 : 2.0;

  float activeRow = floor(u_stitchMarch * u_rows);
  float rowMod = mod(mod(row, u_rows) + u_rows, u_rows);
  float actMod = mod(mod(activeRow, u_rows) + u_rows, u_rows);
  float isActive = abs(rowMod - actMod) < 0.5 ? 1.0 : 0.0;

  vec3 rgb;
  if (u_modActive == 0.0) {
    // Static branch — hard row test, must match CPU generate() exactly.
    float bucketF = isActive > 0.5 ? 4.0 : baseBucket;
    int bucket = int(mod(bucketF, float(PALETTE_SIZE)));
    bucket = clamp(bucket, 0, PALETTE_SIZE - 1);
    rgb = paletteRGB(bucket);
  } else {
    // Animated branch — soft glow on the active row for a smoother march.
    int base = int(mod(baseBucket, float(PALETTE_SIZE)));
    base = clamp(base, 0, PALETTE_SIZE - 1);
    rgb = mix(paletteRGB(base), paletteRGB(4), isActive);
  }

  outColor = vec4(rgb, 1.0);
}