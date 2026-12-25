// =============================================================================
//   peak-pulse-bloom — chevron peaks that pulse and bloom (animated)
//   Basics Wave 1, batch basic-147 (zigzag-chevron family, epic pgen#2934)
// =============================================================================
//
//   User-source half of the assembled shader. Lib chunks are prepended — DO NOT
//   redeclare. PALETTE_SIZE / paletteRGB() come from lib/palette.glsl.
//
//   NO TIME MATH — motion comes from host-resolved u_pulsePhase. u_timeSec MUST
//   NOT be used.
//
//   CPU/GPU PARITY: at u_modActive == 0.0 the GPU output matches CPU generate()
//   pixel-for-pixel — the wrapped triangular pulse (ampScale + bloom) is present
//   in BOTH branches (so it matches at pulsePhase=0), same hard floor() bucket.

uniform float u_rows;       // chevron rows (BASE_ROWS*granularity)
uniform float u_pulsePhase; // host-resolved pulse phase [0,1); neutral 0 = static
uniform float u_peakAmp;    // base chevron peak amplitude (row units)
uniform float u_peakFreq;   // zigzag repeats across the width
uniform float u_pulseDepth; // breathe depth (0..1)

void main() {
  vec2 fragCoord = patternFragCoord();

  float shortEdge = min(u_resolution.x, u_resolution.y);
  vec2 p = (fragCoord - u_resolution * 0.5) / shortEdge;

  float row = p.y * u_rows;

  float t = p.x * u_peakFreq;
  float tri = abs(t - floor(t) - 0.5) * 2.0;

  // Wrapped triangular pulse of pulsePhase in [0,1]; pulse=1 at phase 0.
  float ph = u_pulsePhase - floor(u_pulsePhase);
  float pulse = 1.0 - abs(ph - 0.5) * 2.0;
  float ampScale = 1.0 - u_pulseDepth * (1.0 - pulse);
  float bright = 0.6 + 0.4 * pulse;

  float band = row + tri * u_peakAmp * ampScale;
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

  outColor = vec4(rgb * bright, 1.0);
}
