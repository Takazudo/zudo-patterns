// =============================================================================
//   chevron-sweep-beam — a bright beam sweeping across chevron rows (animated)
//   Basics Wave 1, batch basic-147 (zigzag-chevron family, epic pgen#2934)
// =============================================================================
//
//   User-source half of the assembled shader. Lib chunks are prepended — DO NOT
//   redeclare. PALETTE_SIZE / paletteRGB() come from lib/palette.glsl.
//
//   NO TIME MATH — motion comes from host-resolved u_sweepPhase. u_timeSec MUST
//   NOT be used.
//
//   CPU/GPU PARITY: at u_modActive == 0.0 the GPU output matches CPU generate()
//   pixel-for-pixel — same chevron field, the same hard floor() bucket AND the
//   same triangular beam brightness (the beam is present even at sweepPhase=0).
//   The modulated branch additionally mixes adjacent palette buckets.

uniform float u_rows;       // chevron rows (BASE_ROWS*granularity)
uniform float u_sweepPhase; // host-resolved beam position; neutral 0 = static
uniform float u_peakAmp;    // chevron peak amplitude (row units)
uniform float u_peakFreq;   // zigzag repeats across the width
uniform float u_beamWidth;  // highlight beam width (bands)

void main() {
  vec2 fragCoord = patternFragCoord();

  float shortEdge = min(u_resolution.x, u_resolution.y);
  vec2 p = (fragCoord - u_resolution * 0.5) / shortEdge;

  float row = p.y * u_rows;

  float t = p.x * u_peakFreq;
  float tri = abs(t - floor(t) - 0.5) * 2.0;

  float band = row + tri * u_peakAmp;
  float bucketF = floor(band);

  // Beam brightness — wrapped triangular falloff around u_sweepPhase. Present in
  // BOTH branches so the static branch matches CPU generate() at sweepPhase=0.
  float d = band - u_sweepPhase;
  d = d - floor(d / float(PALETTE_SIZE) + 0.5) * float(PALETTE_SIZE);
  float lit = max(0.0, 1.0 - abs(d) / u_beamWidth);
  float bright = 0.45 + 0.55 * lit;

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
