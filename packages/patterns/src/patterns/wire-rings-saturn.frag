// =============================================================================
//   wire-rings-saturn — tilted concentric orbiting rings, wireframe (animated)
//   Batch 34 wireframe projected solids
// =============================================================================
//
//   User-source half of the assembled fragment shader. The shader loader
//   (packages/sdk/src/glsl/assemble.ts) prepends standard lib chunks
//   (precision, uniforms, transform, hash, noise2d, fbm, palette, helpers2) —
//   DO NOT redeclare. helpers2 provides rot2(). The `transform` chunk provides
//   patternFragCoord() for pixel-space coordinates.
//
//   Standard uniforms available (from lib/uniforms.glsl — listed for reference):
//     u_resolution, u_seed, u_palette[24], v_uv, outColor, u_modActive.
//     u_timeSec is available but MUST NOT be used for motion.
//
//   NO TIME MATH IN THIS SHADER — motion comes from host-resolved u_orbitPhase.
//
//   CPU/GPU PARITY:
//     When u_modActive == 0.0 the GPU output must match CPU generate()
//     pixel-for-pixel. Both sample each ring at fixed angles, tilt + orbit by
//     u_orbitPhase, project, and bucket the min edge distance with hard step().

// Tile size in pixels = BASE_TILE / granularity.
uniform float u_tile;
// Projected solid (outer ring radius) size in pixels = BASE_SOLID * granularity.
uniform float u_solid;
// Edge half-width (glow radius) in pixels = lineWidth slider (def 2.2).
uniform float u_lineWidth;
// Camera Z distance for the perspective divide = camZ slider (def 3.0).
uniform float u_camZ;
// Tilt of the ring plane about the X axis (radians) = tilt slider (def 1.05).
uniform float u_tilt;
// Number of concentric rings = ringCount slider (def 3). Caps the ring loop.
uniform float u_ringCount;
// Already-modulated orbit phase in radians. Neutral = 0 -> static output.
uniform float u_orbitPhase;

const float WRS_PI = 3.14159265358979323846;
const int WRS_SEG = 24;        // samples per ring (constant loop bound)
const int WRS_MAX_RINGS = 8;   // loop cap; active rings = int(u_ringCount)

float segDist(vec2 p, vec2 a, vec2 b) {
  vec2 pa = p - a;
  vec2 ba = b - a;
  float h = clamp(dot(pa, ba) / dot(ba, ba), 0.0, 1.0);
  return length(pa - ba * h);
}

// Sample a point on ring `ri` at angle `ang`, tilt about X, orbit about Y by ph.
vec2 ringPoint(float radius, float ang, float ph) {
  // Ring in the XZ plane (y=0).
  vec3 p = vec3(radius * cos(ang), 0.0, radius * sin(ang));
  // Tilt about X: rotate (y,z).
  vec2 yz = rot2(u_tilt) * vec2(p.y, p.z);
  p.y = yz.x; p.z = yz.y;
  // Orbit about Y: rotate (x,z).
  vec2 xz = rot2(ph) * vec2(p.x, p.z);
  p.x = xz.x; p.z = xz.y;
  // Perspective project.
  return p.xy / (u_camZ - p.z);
}

void main() {
  vec2 fragCoord = patternFragCoord();
  vec2 cell = mod(fragCoord, u_tile) - 0.5 * u_tile;

  float d = 1e9;
  float two = 2.0 * WRS_PI;
  int activeRings = int(floor(u_ringCount + 0.5));
  for (int ri = 0; ri < WRS_MAX_RINGS; ri++) {
    if (ri >= activeRings) break;
    // Ring radii: 0.5, 0.75, 1.0, … of the unit (outer ring = u_solid).
    float radius = (0.5 + 0.25 * float(ri));
    for (int s = 0; s < WRS_SEG; s++) {
      float a0 = two * float(s) / float(WRS_SEG);
      float a1 = two * float(s + 1) / float(WRS_SEG);
      vec2 p0 = ringPoint(radius, a0, u_orbitPhase) * u_solid;
      vec2 p1 = ringPoint(radius, a1, u_orbitPhase) * u_solid;
      d = min(d, segDist(cell, p0, p1));
    }
  }

  vec3 bg = paletteRGB(0);
  vec3 rgb;
  if (u_modActive == 0.0) {
    // Static branch — hard step, must match CPU generate() exactly.
    float on = step(d, u_lineWidth);
    rgb = mix(bg, paletteRGB(1), on);
  } else {
    // Animated branch — smooth neon glow falloff.
    float glow = 1.0 - smoothstep(0.0, u_lineWidth * 2.0, d);
    rgb = mix(bg, paletteRGB(1), glow);
  }

  outColor = vec4(rgb, 1.0);
}
