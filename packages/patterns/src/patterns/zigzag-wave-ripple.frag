// =============================================================================
//   zigzag-wave-ripple — a zigzag wave rippling sideways (animated)
//   Basics Wave 1, batch basic-147 (zigzag-chevron family, epic pgen#2934)
// =============================================================================
//
//   User-source half of the assembled shader. Lib chunks are prepended — DO NOT
//   redeclare. PALETTE_SIZE / paletteRGB() come from lib/palette.glsl.
//
//   NO TIME MATH — motion comes from host-resolved u_wavePhase. u_timeSec MUST
//   NOT be used.
//
//   CPU/GPU PARITY: at u_modActive == 0.0 the GPU output matches CPU generate()
//   pixel-for-pixel — the traveling triangular wave, then hard floor() bucket.

uniform float u_rows;       // zigzag bands across the short edge (BASE_ROWS*granularity)
uniform float u_wavePhase;  // host-resolved sideways travel; neutral 0 = static
uniform float u_rippleAmp;  // vertical band displacement amplitude (row units)
uniform float u_waveFreq;   // zigzag tooth frequency across the width

void main() {
  vec2 fragCoord = patternFragCoord();

  float shortEdge = min(u_resolution.x, u_resolution.y);
  vec2 p = (fragCoord - u_resolution * 0.5) / shortEdge;

  float row = p.y * u_rows;

  // Traveling triangular wave: phase shifts the teeth sideways.
  float t = p.x * u_waveFreq + u_wavePhase;
  float tri = abs(t - floor(t) - 0.5) * 2.0;

  float band = row + tri * u_rippleAmp;
  float bucketF = floor(band);

  vec3 rgb;
  if (u_modActive == 0.0) {
    int bucket = int(mod(bucketF, float(PALETTE_SIZE)));
    bucket = clamp(bucket, 0, PALETTE_SIZE - 1);
    rgb = paletteRGB(bucket);
  } else {
    int i0 = int(mod(bucketF, float(PALETTE_SIZE)));
    int i1 = int(mod(bucketF + 1.0, float(PALETTE_SIZE)));
    i0 = clamp(i0, 0, PALETTE_SIZE - 1);
    i1 = clamp(i1, 0, PALETTE_SIZE - 1);
    rgb = mix(paletteRGB(i0), paletteRGB(i1), fract(band));
  }

  outColor = vec4(rgb, 1.0);
}
