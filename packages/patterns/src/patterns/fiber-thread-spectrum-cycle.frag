// u_timeSec is available (lib/uniforms.glsl) but MUST NOT be used for motion — motion comes from the host-resolved phase uniform.
// =============================================================================
//   fiber-thread-spectrum-cycle — warp threads cycling the palette (animated)
//   Structure epic pgen#2956, sub pgen#2970 — family textiles-weaves
// =============================================================================
//
//   User-source half. Loader prepends standard lib chunks — DO NOT redeclare.
//   patternFragCoord() gives pixel-space coords. NO TIME MATH — motion comes
//   from host-resolved u_threadCycle.
//
//   CPU/GPU PARITY: u_modActive == 0.0 branch byte-matches CPU generate().

uniform float u_threads;
uniform float u_threadCycle;
uniform float u_weftDarken;

void main() {
  vec2 fragCoord = patternFragCoord();
  float shortEdge = min(u_resolution.x, u_resolution.y);
  float u = fragCoord.x / shortEdge;
  float v = fragCoord.y / shortEdge;

  float weftRow = floor(v * u_threads);
  float weftShade = mod(weftRow, 2.0) < 0.5 ? 1.0 : (1.0 - u_weftDarken);

  float col = floor(u * u_threads);

  vec3 rgb;
  if (u_modActive == 0.0) {
    // Static branch — hard index cycle, must match CPU generate() exactly.
    float cycledRaw = floor(col + u_threadCycle);
    float m = mod(cycledRaw, float(PALETTE_SIZE - 1));
    m = mod(m + float(PALETTE_SIZE - 1), float(PALETTE_SIZE - 1));
    int bucket = 1 + int(m);
    bucket = clamp(bucket, 0, PALETTE_SIZE - 1);
    rgb = paletteRGB(bucket);
  } else {
    // Animated branch — smooth crossfade between adjacent spectrum colors.
    float cf = col + u_threadCycle;
    float i0 = floor(cf);
    float m0 = mod(mod(i0, float(PALETTE_SIZE - 1)) + float(PALETTE_SIZE - 1), float(PALETTE_SIZE - 1));
    float m1 = mod(mod(i0 + 1.0, float(PALETTE_SIZE - 1)) + float(PALETTE_SIZE - 1), float(PALETTE_SIZE - 1));
    int b0 = clamp(1 + int(m0), 0, PALETTE_SIZE - 1);
    int b1 = clamp(1 + int(m1), 0, PALETTE_SIZE - 1);
    rgb = mix(paletteRGB(b0), paletteRGB(b1), fract(cf));
  }

  outColor = vec4(rgb * weftShade, 1.0);
}