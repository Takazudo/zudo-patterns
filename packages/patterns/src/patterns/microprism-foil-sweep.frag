// =============================================================================
//   microprism-foil-sweep — triangular three-facet foil under a sweeping light
// =============================================================================
//
//   User-source half of the assembled fragment shader. Standard library chunks
//   provide uniforms, patternFragCoord(), and paletteRGB(). The host resolves
//   the sawtooth motion into u_lightPhase; the shader contains no clock math.

uniform float u_prismPitch;
uniform float u_facetDepth;
uniform float u_highlightWidth;
uniform float u_lightPhase;

const float MFS_PI = 3.14159265358979323846;
const float MFS_TWO_PI = 6.28318530717958647692;
const float MFS_SQRT_THREE_OVER_TWO = 0.86602540378443864676;

float mfsSmoothstep(float edge0, float edge1, float value) {
  float t = clamp((value - edge0) / (edge1 - edge0), 0.0, 1.0);
  return t * t * (3.0 - 2.0 * t);
}

vec3 mfsShade(vec3 color, float shade) {
  if (shade <= 1.0) return color * shade;
  return mix(color, vec3(1.0), clamp(shade - 1.0, 0.0, 1.0));
}

void main() {
  vec2 fragCoord = patternFragCoord();
  vec2 centered = fragCoord - u_resolution * 0.5;
  float pitch = max(u_prismPitch, 1.0);

  // Sixty-degree lattice basis. Each rhombic cell is split into two
  // equilateral triangles, and barycentric weights partition each into facets.
  float v = centered.y / (pitch * MFS_SQRT_THREE_OVER_TWO);
  float u = centered.x / pitch - v * 0.5;
  float cellU = floor(u);
  float cellV = floor(v);
  float fu = fract(u);
  float fv = fract(v);
  float down = (fu + fv <= 1.0) ? 0.0 : 1.0;
  vec3 weights = down == 0.0
    ? vec3(1.0 - fu - fv, fu, fv)
    : vec3(fu + fv - 1.0, 1.0 - fv, 1.0 - fu);

  int facet = 0;
  if (weights.y > weights.x && weights.y >= weights.z) {
    facet = 1;
  } else if (weights.z > weights.x && weights.z > weights.y) {
    facet = 2;
  }

  float orientationClass = mod(cellU * 2.0 + cellV * 3.0 + down * 5.0, 9.0);
  float orientationOffset = (orientationClass - 4.0) * (MFS_PI / 36.0);
  float facetAngle = float(facet) * (MFS_TWO_PI / 3.0)
    + down * (MFS_PI / 3.0)
    + orientationOffset;
  float lightPhase = mod(u_lightPhase, MFS_TWO_PI);
  // Fixed grazing elevation + ordered blaze tilt mirrors the CPU fallback.
  // The z-normal component keeps opposite sweep azimuths from becoming a
  // simple globally permuted facet response.
  float facetElevation = 0.7 + (orientationClass - 4.0) * 0.035 + down * 0.08;
  float normalDotLight = cos(facetAngle - lightPhase) * 0.88
    + facetElevation * 0.12;
  float alignment = 0.5 + 0.5 * normalDotLight;
  float flash = mfsSmoothstep(1.0 - u_highlightWidth, 1.0, alignment);
  float diffuse = 0.52 + 0.34 * u_facetDepth * max(0.0, normalDotLight);
  float shade = diffuse + flash * (0.5 + u_facetDepth * 0.42);

  int paletteIndex = 1 + int(mod(cellU + cellV * 2.0 + float(facet) + down * 2.0, 7.0));
  vec3 facetColor = mfsShade(paletteRGB(paletteIndex), shade);
  float edgeDistance = min(weights.x, min(weights.y, weights.z));
  float seamDistance = min(
    abs(weights.x - weights.y),
    min(abs(weights.y - weights.z), abs(weights.z - weights.x))
  );
  float triangleInterior = mfsSmoothstep(0.012, 0.055, edgeDistance);
  float facetInterior = mfsSmoothstep(0.012, 0.045, seamDistance);
  vec3 resolved = mix(paletteRGB(0), facetColor, triangleInterior);
  resolved = mfsShade(resolved, 0.72 + facetInterior * 0.28);

  // Static and modulated branches share the same hard facet topology. Only
  // the host-resolved light vector changes; no random sparkle state appears.
  vec3 rgb;
  if (u_modActive == 0.0) {
    rgb = resolved;
  } else {
    rgb = resolved;
  }
  outColor = vec4(rgb, 1.0);
}
