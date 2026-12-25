// =============================================================================
//   tile-spark-twinkle-grid — tile grid where individual tiles twinkle on their
//   own phase offset (animated) — epic pgen#2956, batch basic-154 sub pgen#2964
// =============================================================================
//   Lib chunks prepended by loader — DO NOT redeclare. hash21() comes from the
//   lib hash chunk. NO TIME MATH — u_twinklePhase host-resolved.
//   u_modActive==0.0 must byte-match CPU generate().
//   u_timeSec is available from the lib but MUST NOT be used for motion.

uniform float u_twinklePhase; // host-resolved twinkle phase
uniform float u_tileScale;    // tiles across the short edge
uniform float u_twinkleGain;  // brightness boost at full twinkle

void main() {
  vec2 fragCoord = patternFragCoord();
  float shortEdge = min(u_resolution.x, u_resolution.y);
  float cell = shortEdge / u_tileScale;

  float col = floor(fragCoord.x / cell);
  float row = floor(fragCoord.y / cell);

  int bucket = int(mod(col * 7.0 + row * 3.0, float(PALETTE_SIZE - 1)));
  bucket = clamp(bucket, 0, PALETTE_SIZE - 2) + 1;
  vec3 base = paletteRGB(bucket);

  // Per-tile deterministic phase offset so tiles twinkle independently.
  // hash21() comes from the lib hash chunk (vec2 -> [0,1)).
  float off = hash21(vec2(col, row));
  float arg = u_twinklePhase + off;
  float tw = cos(arg * 6.28318530718);

  vec3 rgb;
  if (u_modActive == 0.0) {
    // Static branch — hard: tile is "sparked" when its cosine is near peak.
    float lit = step(0.7, tw);
    rgb = mix(base, min(base * (1.0 + u_twinkleGain) + 0.1, vec3(1.0)), lit);
  } else {
    // Animated branch — smooth per-tile pulse.
    float glow = clamp((tw + 1.0) * 0.5, 0.0, 1.0);
    rgb = mix(base, min(base * (1.0 + u_twinkleGain) + 0.1, vec3(1.0)), glow);
  }

  outColor = vec4(rgb, 1.0);
}
