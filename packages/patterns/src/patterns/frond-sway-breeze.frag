// =============================================================================
//   frond-sway-breeze — vertical fronds swaying in a breeze (animated)
//   GLSL Animated Patterns — nature-animal batch basic-170
// =============================================================================
//
//   User-source half of the assembled fragment shader. The loader prepends
//   standard lib chunks (precision, uniforms, transform, hash, noise2d, fbm,
//   palette, helpers2) — DO NOT redeclare. transform provides patternFragCoord().
//
//   NO TIME MATH — motion comes from host-resolved u_swayPhase.
//
//   CPU/GPU PARITY: when u_modActive == 0.0 the GPU output matches CPU
//   generate() — same column mapping, same hard blade test, same shade taper.

uniform float u_columns;     // column count * granularity
uniform float u_swayPhase;   // already-modulated sway offset (radians); neutral 0
uniform float u_swayAmp;     // max horizontal bend amplitude
uniform float u_bladeWidth;  // blade half-width (fraction of a column)
uniform float u_waveFreq;    // vertical bend wave frequency

const float FSB_TWO_PI = 6.28318530717958647692;

void main() {
  vec2 fragCoord = patternFragCoord();

  // v: 0 at bottom (root), 1 at top (tip). Mirrors CPU (1 - y/height).
  float v = 1.0 - fragCoord.y / u_resolution.y;
  float u = (fragCoord.x / u_resolution.x) * u_columns;
  float colF = floor(u);
  float frac = u - colF;

  float colPhase = colF * 0.7;
  float bend = sin(v * u_waveFreq * FSB_TWO_PI + colPhase + u_swayPhase) * u_swayAmp * v;
  float axis = 0.5 + bend;
  float dist = abs(frac - axis);

  int bucket = int(mod(colF, float(PALETTE_SIZE)));
  bucket = clamp(bucket, 0, PALETTE_SIZE - 1);

  vec3 rgb;
  if (u_modActive == 0.0) {
    // Static branch — hard blade test, must match CPU generate() exactly.
    if (dist <= u_bladeWidth) {
      float shade = 0.55 + 0.45 * v;
      rgb = paletteRGB(bucket) * shade;
    } else {
      rgb = paletteRGB(0);
    }
  } else {
    // Animated branch — soft anti-aliased blade edge for smoother motion.
    float edge = smoothstep(u_bladeWidth, u_bladeWidth - 0.02, dist);
    float shade = 0.55 + 0.45 * v;
    vec3 blade = paletteRGB(bucket) * shade;
    rgb = mix(paletteRGB(0), blade, edge);
  }

  outColor = vec4(rgb, 1.0);
}
