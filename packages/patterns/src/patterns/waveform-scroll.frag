// =============================================================================
//   waveform-scroll — scrolling stacked audio-waveform lanes (animated)
//   Science & Diagrams family, batch basic-192 (epic pgen#2960)
// =============================================================================
//
//   Standard lib chunks prepended by the loader — DO NOT redeclare.
//   NO TIME MATH — motion comes from host-resolved u_scrollPhase.
//   CPU/GPU PARITY: u_modActive == 0.0 branch must byte-match CPU generate().

uniform float u_lanes;       // lanes * granularity
uniform float u_scrollPhase; // host-resolved horizontal scroll (neutral 0)
uniform float u_waves;       // wave cycles across canvas width
uniform float u_traceWidth;  // trace half-thickness

const float WFS_TWO_PI = 6.28318530717958647692;

void main() {
  vec2 fragCoord = patternFragCoord();

  // Lane coordinate: y scaled to lane index space. Same mapping as CPU.
  float ly = (fragCoord.y / u_resolution.y) * u_lanes;
  float laneIdx = floor(ly);
  float laneLocal = (ly - laneIdx) - 0.5;

  float ux = fragCoord.x / u_resolution.x;

  float phase = (ux + u_scrollPhase) * (u_waves * WFS_TWO_PI) + laneIdx * 0.7;
  float wave = sin(phase) * 0.4;

  float dist = abs(laneLocal - wave);
  float onTrace = dist < u_traceWidth ? 1.0 : 0.0;

  int bucket = 0;
  if (onTrace > 0.5) {
    bucket = int(mod(laneIdx, 6.0)) + 2;
  }
  bucket = clamp(bucket, 0, PALETTE_SIZE - 1);

  // §6 u_modActive gate: both paths use the same hard per-lane bucket (the
  // scroll carrier animates by advancing the waveform phase, not by blending
  // palette indices), so static and animated resolve identically. The explicit
  // gate keeps the static branch a literal byte-match of CPU generate().
  vec3 rgb;
  if (u_modActive == 0.0) {
    rgb = paletteRGB(bucket);
  } else {
    rgb = paletteRGB(bucket);
  }
  outColor = vec4(rgb, 1.0);
}
