// =============================================================================
//   scallop-fan-shimmer-pulse — fish-scale scallop fan + shimmer pulse (animated)
//   Basics Wave 1, batch basic-148 (waves-scallops), epic pgen#2934
// =============================================================================
//
//   Loader prepends standard lib chunks (precision, uniforms, transform, hash,
//   noise2d, fbm, palette, helpers2) — DO NOT redeclare. PALETTE_SIZE/paletteRGB
//   from palette.glsl; patternFragCoord() from transform.glsl.
//
//   NO TIME MATH — motion from host-resolved u_shimmerPhase. At u_modActive==0.0
//   the GPU hard-buckets the shimmer (floor) so it byte-matches CPU generate();
//   the modulated branch smooths it.

uniform float u_radius;         // scallop radius px (= BASE_RADIUS / granularity)
uniform float u_shimmerPhase;   // host-resolved shimmer phase; neutral 0
uniform float u_shimmerFreq;    // shimmer spatial frequency
uniform float u_shimmerLevels;  // discrete shimmer levels
uniform float u_fillRatio;      // disc fill fraction of the radius

void main() {
  vec2 fragCoord = patternFragCoord();

  float rowH = u_radius;
  float colW = u_radius * 2.0;

  // Nearest scallop center over the two candidate rows (fish-scale stagger).
  float bestCx = 0.0;
  float bestCy = 0.0;
  float bestD = 1.0e20;
  float bestIdxF = 0.0;
  for (int dr = 0; dr <= 1; dr++) {
    float row = floor(fragCoord.y / rowH) - float(dr);
    float cy = row * rowH;
    float xOff = (mod(row, 2.0) == 0.0) ? 0.0 : u_radius;
    float col = floor((fragCoord.x - xOff) / colW + 0.5);
    float cx = col * colW + xOff;
    vec2 d = fragCoord - vec2(cx, cy);
    float dd = dot(d, d);
    if (dd < bestD) {
      bestD = dd;
      bestCx = cx;
      bestCy = cy;
      bestIdxF = mod(mod(row * 5.0 + col * 3.0, 7.0) + 7.0, 7.0) + 1.0; // 1..7
    }
  }

  int colorIdx = clamp(int(bestIdxF), 1, PALETTE_SIZE - 1);
  vec3 bg = paletteRGB(0);
  vec3 fg = paletteRGB(colorIdx);

  float dist = sqrt(bestD);

  // Travelling shimmer at the scallop center.
  float proj = bestCx * 0.6 + bestCy * 0.8;
  float waveRaw = 0.5 + 0.5 * cos(proj * u_shimmerFreq - u_shimmerPhase);

  float bright;
  if (u_modActive == 0.0) {
    float level = min(u_shimmerLevels - 1.0, floor(waveRaw * u_shimmerLevels));
    bright = (level + 1.0) / u_shimmerLevels;
  } else {
    bright = clamp(waveRaw + 1.0 / u_shimmerLevels, 1.0 / u_shimmerLevels, 1.0);
  }

  vec3 rgb;
  if (dist <= u_radius * u_fillRatio) {
    rgb = mix(bg, fg, bright);
  } else {
    rgb = bg;
  }

  outColor = vec4(rgb, 1.0);
}
