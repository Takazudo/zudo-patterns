// =============================================================================
//   cell-membrane-pulse — living cells with pulsing membranes (animated)
//   GLSL Animated Patterns — nature-animal batch basic-170
// =============================================================================
//
//   User-source half. Loader prepends standard lib chunks — DO NOT redeclare.
//   transform provides patternFragCoord().
//
//   NO TIME MATH — motion comes from host-resolved u_pulsePhase.
//
//   CPU/GPU PARITY: when u_modActive == 0.0 the GPU output matches CPU
//   generate() — same cell lattice, same per-cell pulse stagger, same membrane
//   annulus test, same per-cell hash banding.

uniform float u_cells;       // cells across short edge * granularity
uniform float u_pulsePhase;  // already-modulated pulse offset (radians); neutral 0
uniform float u_membrane;    // base membrane radius (fraction of a cell)
uniform float u_pulseAmp;    // membrane swell amplitude
uniform float u_shell;       // membrane shell thickness

const float CMP_TWO_PI = 6.28318530717958647692;

void main() {
  vec2 fragCoord = patternFragCoord();

  float shortEdge = min(u_resolution.x, u_resolution.y);
  float gx = (fragCoord.x / shortEdge) * u_cells;
  float gy = (fragCoord.y / shortEdge) * u_cells;
  float cellX = floor(gx);
  float cellY = floor(gy);
  float fx = gx - cellX - 0.5;
  float fy = gy - cellY - 0.5;

  float d = sqrt(fx * fx + fy * fy);
  float stagger = (cellX * 0.5 + cellY * 0.3) * CMP_TWO_PI;
  float radius = u_membrane + u_pulseAmp * sin(u_pulsePhase + stagger);
  float shellDist = abs(d - radius);

  // Per-cell hash — mirrors CPU (cellX*5 + cellY*11) % PALETTE_SIZE.
  float cellHash = mod(cellX * 5.0 + cellY * 11.0, float(PALETTE_SIZE));
  int bucket = int(mod(cellHash, float(PALETTE_SIZE)));
  bucket = clamp(bucket, 0, PALETTE_SIZE - 1);

  vec3 rgb;
  if (u_modActive == 0.0) {
    // Static branch — hard annulus test, must match CPU generate() exactly.
    rgb = (shellDist <= u_shell) ? paletteRGB(bucket) : paletteRGB(0);
  } else {
    // Animated branch — soft membrane edge for a smoother pulse.
    float edge = smoothstep(u_shell, u_shell - 0.02, shellDist);
    rgb = mix(paletteRGB(0), paletteRGB(bucket), edge);
  }

  outColor = vec4(rgb, 1.0);
}
