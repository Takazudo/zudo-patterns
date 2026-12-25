// =============================================================================
//   mosaic-crest-wave-glow — mosaic tile grid lit by a travelling sine wave crest
//   (animated) — epic pgen#2956, batch basic-154 sub pgen#2964
// =============================================================================
//   Lib chunks prepended by loader — DO NOT redeclare. NO TIME MATH —
//   u_wavePhase host-resolved. u_modActive==0.0 must byte-match CPU.
//   u_timeSec is available from the lib but MUST NOT be used for motion.

uniform float u_wavePhase;    // host-resolved wave phase
uniform float u_tileScale;    // tiles across the short edge
uniform float u_waveFreq;     // wave crests across the grid

void main() {
  vec2 fragCoord = patternFragCoord();
  float shortEdge = min(u_resolution.x, u_resolution.y);
  float cell = shortEdge / u_tileScale;

  float col = floor(fragCoord.x / cell);
  float row = floor(fragCoord.y / cell);

  int bucket = int(mod(col * 5.0 + row * 2.0, float(PALETTE_SIZE - 1)));
  bucket = clamp(bucket, 0, PALETTE_SIZE - 2) + 1;
  vec3 base = paletteRGB(bucket);

  // Wave argument from the tile diagonal coordinate.
  float arg = (col + row) / u_tileScale * u_waveFreq - u_wavePhase;
  float wave = cos(arg * 6.28318530718);

  vec3 rgb;
  if (u_modActive == 0.0) {
    // Static branch — hard crest test: top of the wave glows.
    float lit = step(0.6, wave);
    rgb = mix(base, min(base * 1.7 + 0.2, vec3(1.0)), lit);
  } else {
    // Animated branch — smooth glow that follows the wave amplitude.
    float glow = clamp((wave + 1.0) * 0.5, 0.0, 1.0);
    rgb = mix(base, min(base * 1.7 + 0.2, vec3(1.0)), glow);
  }

  outColor = vec4(rgb, 1.0);
}
