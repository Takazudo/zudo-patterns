// u_timeSec is available (lib/uniforms.glsl) but MUST NOT be used for motion — motion comes from the host-resolved phase uniform.
// =============================================================================
//   warp-shimmer-sweep-sheen — diagonal twill with a sweeping sheen (animated)
//   Structure epic pgen#2956, sub pgen#2970 — family textiles-weaves
// =============================================================================
//
//   User-source half. Loader prepends standard lib chunks — DO NOT redeclare.
//   patternFragCoord() gives pixel-space coords. NO TIME MATH — motion comes
//   from host-resolved u_shimmerSweep.
//
//   CPU/GPU PARITY: u_modActive == 0.0 branch byte-matches CPU generate().

uniform float u_bands;
uniform float u_shimmerSweep;
uniform float u_sheenWidth;

void main() {
  vec2 fragCoord = patternFragCoord();
  float shortEdge = min(u_resolution.x, u_resolution.y);
  float u = fragCoord.x / shortEdge;
  float v = fragCoord.y / shortEdge;

  float diag = (u + v) * 0.5;
  float band = floor(diag * u_bands);
  float baseBucket = mod(band, 3.0) < 0.5 ? 1.0 : 2.0;

  float d01 = fract(diag);
  float ds = abs(d01 - u_shimmerSweep);
  float dist = min(ds, 1.0 - ds);

  vec3 rgb;
  if (u_modActive == 0.0) {
    // Static branch — hard sheen test, must match CPU generate() exactly.
    float lit = dist < u_sheenWidth ? 1.0 : 0.0;
    float bucketF = lit > 0.5 ? 5.0 : baseBucket;
    int bucket = int(mod(bucketF, float(PALETTE_SIZE)));
    bucket = clamp(bucket, 0, PALETTE_SIZE - 1);
    rgb = paletteRGB(bucket);
  } else {
    // Animated branch — soft sheen falloff for a glossy sweep.
    float lit = 1.0 - smoothstep(u_sheenWidth * 0.5, u_sheenWidth, dist);
    int base = int(mod(baseBucket, float(PALETTE_SIZE)));
    base = clamp(base, 0, PALETTE_SIZE - 1);
    rgb = mix(paletteRGB(base), paletteRGB(5), lit);
  }

  outColor = vec4(rgb, 1.0);
}