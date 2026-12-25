// =============================================================================
//   checker-tile-flip-cascade — checkerboard tiles flip color in a diagonal
//   cascade (animated) — epic pgen#2956, batch basic-154 sub pgen#2964
// =============================================================================
//   Lib chunks prepended by loader — DO NOT redeclare. NO TIME MATH —
//   u_flipPhase host-resolved. u_modActive==0.0 must byte-match CPU generate().
//   u_timeSec is available from the lib but MUST NOT be used for motion.

uniform float u_flipPhase;    // host-resolved flip cascade progress
uniform float u_tileScale;    // tiles across the short edge
uniform float u_cascadeSpan;  // diagonal delay spread (cells)

void main() {
  vec2 fragCoord = patternFragCoord();
  float shortEdge = min(u_resolution.x, u_resolution.y);
  float cell = shortEdge / u_tileScale;

  float col = floor(fragCoord.x / cell);
  float row = floor(fragCoord.y / cell);

  // Checker parity selects between two palette buckets (front/back of the tile).
  float parity = mod(col + row, 2.0);
  int front = int(mod(col * 2.0 + row, float(PALETTE_SIZE - 1)));
  front = clamp(front, 0, PALETTE_SIZE - 2) + 1;
  int back = int(mod(col + row * 2.0 + 3.0, float(PALETTE_SIZE - 1)));
  back = clamp(back, 0, PALETTE_SIZE - 2) + 1;

  // Per-tile flip delay marches along the diagonal → cascade.
  float delay = (col + row) / max(u_cascadeSpan, 0.0001);
  float local = fract(u_flipPhase - delay);

  vec3 rgb;
  if (u_modActive == 0.0) {
    // Static branch — hard flip at the half mark (front for first half, back after).
    float flipped = step(0.5, local);
    int b = flipped > 0.5 ? back : front;
    // Parity offsets which face shows first, keeping the checker readable.
    b = parity < 0.5 ? b : (b == front ? back : front);
    rgb = paletteRGB(b);
  } else {
    // Animated branch — smooth cross-fade through the flip.
    float t = smoothstep(0.4, 0.6, local);
    vec3 f = parity < 0.5 ? paletteRGB(front) : paletteRGB(back);
    vec3 k = parity < 0.5 ? paletteRGB(back) : paletteRGB(front);
    rgb = mix(f, k, t);
  }

  outColor = vec4(rgb, 1.0);
}
