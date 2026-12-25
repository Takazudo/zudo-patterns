// =============================================================================
//   chevron-color-cycle — fixed chevrons with cycling colors (animated)
//   Basics Wave 1, batch basic-147 (zigzag-chevron family, epic pgen#2934)
// =============================================================================
//
//   User-source half of the assembled shader. Lib chunks are prepended — DO NOT
//   redeclare. PALETTE_SIZE / paletteRGB() come from lib/palette.glsl.
//
//   NO TIME MATH — motion comes from host-resolved u_cyclePhase. u_timeSec MUST
//   NOT be used.
//
//   CPU/GPU PARITY: at u_modActive == 0.0 the GPU output matches CPU generate()
//   pixel-for-pixel — fixed chevron band + integer floor(cyclePhase) palette
//   rotation, hard bucket. The modulated branch mixes adjacent palette colours
//   across fract(cyclePhase) for a smooth colour wash.

uniform float u_rows;       // chevron rows (BASE_ROWS*granularity)
uniform float u_cyclePhase; // host-resolved palette rotation; neutral 0 = static
uniform float u_peakAmp;    // chevron peak amplitude (row units)
uniform float u_peakFreq;   // zigzag repeats across the width

void main() {
  vec2 fragCoord = patternFragCoord();

  float shortEdge = min(u_resolution.x, u_resolution.y);
  vec2 p = (fragCoord - u_resolution * 0.5) / shortEdge;

  float row = p.y * u_rows;

  float t = p.x * u_peakFreq;
  float tri = abs(t - floor(t) - 0.5) * 2.0;

  float band = row + tri * u_peakAmp;
  float chevF = floor(band);

  vec3 rgb;
  if (u_modActive == 0.0) {
    // Integer palette rotation — floor() so colours snap (matches CPU).
    float bucketF = chevF + floor(u_cyclePhase);
    int bucket = int(mod(bucketF, float(PALETTE_SIZE)));
    bucket = clamp(bucket, 0, PALETTE_SIZE - 1);
    rgb = paletteRGB(bucket);
  } else {
    // Smooth colour wash — mix adjacent palette colours across the cycle.
    float baseF = chevF + floor(u_cyclePhase);
    int i0 = int(mod(baseF, float(PALETTE_SIZE)));
    int i1 = int(mod(baseF + 1.0, float(PALETTE_SIZE)));
    i0 = clamp(i0, 0, PALETTE_SIZE - 1);
    i1 = clamp(i1, 0, PALETTE_SIZE - 1);
    rgb = mix(paletteRGB(i0), paletteRGB(i1), fract(u_cyclePhase));
  }

  outColor = vec4(rgb, 1.0);
}
