// u_timeSec is available (lib/uniforms.glsl) but MUST NOT be used for motion — motion comes from the host-resolved phase uniform.
// =============================================================================
//   charmeuse-satin-sheen-glide — satin floats + gliding sheen (animated)
//   Structure epic pgen#2956, sub pgen#2970 — family textiles-weaves
// =============================================================================
//
//   User-source half. Loader prepends standard lib chunks — DO NOT redeclare.
//   patternFragCoord() gives pixel-space coords. NO TIME MATH — motion comes
//   from host-resolved u_sheenGlide.
//
//   CPU/GPU PARITY: u_modActive == 0.0 branch byte-matches CPU generate().

uniform float u_floats;
uniform float u_sheenGlide;
uniform float u_sheenSpread;

void main() {
  vec2 fragCoord = patternFragCoord();
  float shortEdge = min(u_resolution.x, u_resolution.y);
  float u = fragCoord.x / shortEdge;

  float col = floor(u * u_floats);
  float baseBucket = mod(col, 2.0) < 0.5 ? 1.0 : 2.0;

  float fu = fract(u);
  float du = abs(fu - u_sheenGlide);
  float dist = min(du, 1.0 - du);

  vec3 rgb;
  if (u_modActive == 0.0) {
    // Static branch — hard sheen test, must match CPU generate() exactly.
    float lit = dist < u_sheenSpread ? 1.0 : 0.0;
    float bucketF = lit > 0.5 ? 6.0 : baseBucket;
    int bucket = int(mod(bucketF, float(PALETTE_SIZE)));
    bucket = clamp(bucket, 0, PALETTE_SIZE - 1);
    rgb = paletteRGB(bucket);
  } else {
    // Animated branch — smooth specular falloff for a glossy satin glide.
    float lit = 1.0 - smoothstep(u_sheenSpread * 0.4, u_sheenSpread, dist);
    int base = int(mod(baseBucket, float(PALETTE_SIZE)));
    base = clamp(base, 0, PALETTE_SIZE - 1);
    rgb = mix(paletteRGB(base), paletteRGB(6), lit);
  }

  outColor = vec4(rgb, 1.0);
}