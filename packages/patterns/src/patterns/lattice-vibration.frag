// =============================================================================
//   lattice-vibration — crystal lattice nodes vibrating in place (animated)
//   Science & Diagrams family, batch basic-192 (epic pgen#2960)
// =============================================================================
//
//   Standard lib chunks prepended by the loader — DO NOT redeclare.
//   NO TIME MATH — motion comes from host-resolved u_vibePhase.
//   CPU/GPU PARITY: u_modActive == 0.0 branch must byte-match CPU generate().

uniform float u_nodes;      // nodes * granularity
uniform float u_vibePhase;  // host-resolved vibration phase (neutral 0)
uniform float u_amplitude;  // displacement amplitude (fraction of a cell)
uniform float u_dotRadius;  // node dot radius (fraction of a cell)

const float LVB_TWO_PI = 6.28318530717958647692;

void main() {
  vec2 fragCoord = patternFragCoord();
  float shortEdge = min(u_resolution.x, u_resolution.y);
  float ux = (fragCoord.x / shortEdge) * u_nodes;
  float uy = (fragCoord.y / shortEdge) * u_nodes;

  float cellX = floor(ux);
  float cellY = floor(uy);
  float lx = (ux - cellX) - 0.5;
  float ly = (uy - cellY) - 0.5;

  // Per-node displacement — same order as CPU generate().
  float dx = sin(u_vibePhase * LVB_TWO_PI + cellX * 1.3) * u_amplitude;
  float dy = cos(u_vibePhase * LVB_TWO_PI + cellY * 1.7) * u_amplitude;

  float ddx = lx - dx;
  float ddy = ly - dy;
  float dist = sqrt(ddx * ddx + ddy * ddy);
  float onNode = dist < u_dotRadius ? 1.0 : 0.0;

  int bucket = 0;
  if (onNode > 0.5) {
    bucket = int(mod(cellX + cellY, 6.0)) + 2;
  }
  bucket = clamp(bucket, 0, PALETTE_SIZE - 1);

  // §6 u_modActive gate: both paths use the same hard per-node bucket (the
  // vibe carrier animates by displacing node centers, not by blending palette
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
