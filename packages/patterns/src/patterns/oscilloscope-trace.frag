// =============================================================================
//   oscilloscope-trace — scope graticule with a sweeping sine beam (animated)
//   Science & Diagrams family, batch basic-192 (epic pgen#2960)
// =============================================================================
//
//   Standard lib chunks prepended by the loader — DO NOT redeclare.
//   NO TIME MATH — motion comes from host-resolved u_tracePhase.
//   CPU/GPU PARITY: u_modActive == 0.0 branch must byte-match CPU generate().

uniform float u_divisions;  // divisions * granularity
uniform float u_tracePhase; // host-resolved beam sweep (neutral 0)
uniform float u_beamWaves;  // beam wave cycles across width
uniform float u_gridWidth;  // graticule line thickness

const float OST_TWO_PI = 6.28318530717958647692;

void main() {
  vec2 fragCoord = patternFragCoord();

  float vx = fragCoord.x / u_resolution.x;
  float vy = fragCoord.y / u_resolution.y;

  float gx = vx * u_divisions;
  float gy = vy * u_divisions;
  float gxf = abs((gx - floor(gx)) - 0.5);
  float gyf = abs((gy - floor(gy)) - 0.5);

  float onGrid =
    (gxf > (0.5 - u_gridWidth) || gyf > (0.5 - u_gridWidth)) ? 1.0 : 0.0;

  float phase = (vx + u_tracePhase) * (u_beamWaves * OST_TWO_PI);
  float beamY = 0.5 + sin(phase) * 0.35;
  float beamDist = abs(vy - beamY);
  float onBeam = beamDist < 0.03 ? 1.0 : 0.0;

  int bucket = 0;
  if (onBeam > 0.5) {
    bucket = 2;
  } else if (onGrid > 0.5) {
    bucket = 1;
  }
  bucket = clamp(bucket, 0, PALETTE_SIZE - 1);

  // §6 u_modActive gate: both paths use the same hard bucket selection (the
  // trace carrier animates by sweeping the beam phase, not by blending palette
  // indices), so static and animated resolve identically. The explicit gate
  // keeps the static branch a literal byte-match of CPU generate().
  vec3 rgb;
  if (u_modActive == 0.0) {
    rgb = paletteRGB(bucket);
  } else {
    rgb = paletteRGB(bucket);
  }
  outColor = vec4(rgb, 1.0);
}
