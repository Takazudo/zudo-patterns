// =============================================================================
//   vine-tendril-creep — climbing vines with creeping tendrils (animated)
//   GLSL Animated Patterns — nature-animal batch basic-170
// =============================================================================
//
//   User-source half. Loader prepends standard lib chunks — DO NOT redeclare.
//   transform provides patternFragCoord().
//
//   NO TIME MATH — motion comes from host-resolved u_creepPhase.
//
//   CPU/GPU PARITY: when u_modActive == 0.0 the GPU output matches CPU
//   generate() — same row mapping, same serpentine stem test, same banding.

uniform float u_rows;        // row count * granularity
uniform float u_creepPhase;  // already-modulated creep offset (radians); neutral 0
uniform float u_waveCount;   // serpentine wave count across the width
uniform float u_serpAmp;     // vertical snake amplitude (fraction of a row)
uniform float u_stemWidth;   // stem half-thickness (fraction of a row)

const float VTC_TWO_PI = 6.28318530717958647692;

void main() {
  vec2 fragCoord = patternFragCoord();

  float u = (fragCoord.y / u_resolution.y) * u_rows;
  float rowF = floor(u);
  float frac = u - rowF;

  float xn = fragCoord.x / u_resolution.x;
  float rowPhase = rowF * 1.3;
  float snake = 0.5 + sin(xn * u_waveCount * VTC_TWO_PI + rowPhase + u_creepPhase) * u_serpAmp;
  float dist = abs(frac - snake);

  int bucket = int(mod(rowF, float(PALETTE_SIZE)));
  bucket = clamp(bucket, 0, PALETTE_SIZE - 1);

  vec3 rgb;
  if (u_modActive == 0.0) {
    // Static branch — hard stem test, must match CPU generate() exactly.
    rgb = (dist <= u_stemWidth) ? paletteRGB(bucket) : paletteRGB(0);
  } else {
    // Animated branch — soft stem edge for smoother creep.
    float edge = smoothstep(u_stemWidth, u_stemWidth - 0.015, dist);
    rgb = mix(paletteRGB(0), paletteRGB(bucket), edge);
  }

  outColor = vec4(rgb, 1.0);
}
