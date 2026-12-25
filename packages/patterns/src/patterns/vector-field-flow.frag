// =============================================================================
//   vector-field-flow — streaming vector-field dashes (animated)
//   Science & Diagrams family, batch basic-192 (epic pgen#2960)
// =============================================================================
//
//   Standard lib chunks prepended by the loader — DO NOT redeclare.
//   NO TIME MATH — motion comes from host-resolved u_flowPhase.
//   CPU/GPU PARITY: u_modActive == 0.0 branch must byte-match CPU generate().

uniform float u_cells;       // cells * granularity
uniform float u_flowPhase;   // host-resolved dash phase (neutral 0)
uniform float u_swirl;       // field swirl frequency
uniform float u_thickness;   // dash perpendicular half-width

const float VFF_PI = 3.14159265358979323846;

void main() {
  vec2 fragCoord = patternFragCoord();
  float shortEdge = min(u_resolution.x, u_resolution.y);
  // NOT centered — same top-left grid mapping as CPU generate().
  float ux = (fragCoord.x / shortEdge) * u_cells;
  float uy = (fragCoord.y / shortEdge) * u_cells;

  float cellX = floor(ux);
  float cellY = floor(uy);
  float lx = (ux - cellX) - 0.5;
  float ly = (uy - cellY) - 0.5;

  // Flow angle for this cell — smooth sinusoidal field. Same order as CPU.
  float fa = sin(cellX * (u_swirl * 0.5)) + cos(cellY * (u_swirl * 0.5));
  float angle = fa * VFF_PI;
  float ca = cos(angle);
  float sa = sin(angle);

  float along = lx * ca + ly * sa;
  float perp = -lx * sa + ly * ca;

  float dashCoord = along + u_flowPhase;
  float dashU = (dashCoord * 2.0) - floor(dashCoord * 2.0);
  float onDash = (abs(perp) < u_thickness && dashU < 0.5) ? 1.0 : 0.0;

  int bucket = 0;
  if (onDash > 0.5) {
    bucket = int(mod(cellX + cellY, 6.0)) + 2;
  }
  bucket = clamp(bucket, 0, PALETTE_SIZE - 1);

  // §6 u_modActive gate: both paths use the same hard per-cell bucket (the flow
  // carrier animates by advancing the dash phase, not by blending palette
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
