// =============================================================================
//   relief-cobble — jittered cobblestone mounds, shaded by a sweeping light
//   GLSL Animated Patterns epic pgen#2522 / batch 33, sub pgen#2642
// =============================================================================
//
//   User-source half of the assembled fragment shader. The shader loader
//   (packages/sdk/src/glsl/assemble.ts) prepends standard lib chunks
//   (precision, uniforms, transform, hash, noise2d, fbm, palette, helpers2) —
//   DO NOT redeclare. The `transform` chunk provides patternFragCoord().
//
//   Standard uniforms available (from lib/uniforms.glsl — listed for reference):
//     u_resolution, u_seed, u_palette[24], v_uv, outColor, u_modActive.
//     u_timeSec is available but MUST NOT be used for motion.
//
//   NO TIME MATH IN THIS SHADER — motion comes from host-resolved u_lightAngle.
//     Here the phase rotates the LIGHT, not the relief: the heightfield is
//     static and the sun sweeps around it.
//
//   CPU/GPU PARITY:
//     When u_modActive == 0.0 the GPU output matches CPU generate() — both use
//     the same portable sin-based cell hash (NOT lib hash21), the same mound
//     height, central-difference normal, and palette bucket selection.

// Cobble cells across the short edge = cobbleCells * granularity.
uniform float u_cells;

// Already-modulated light azimuth (radians). Neutral = 0 → static output.
uniform float u_lightAngle;

// Structural sliders (seedRandomize:false, not modulatable). Mound peak height
// (default 0.7) and specular highlight strength (default 0.3) reproduce the old
// constants.
uniform float u_moundAmp;
uniform float u_specStrength;

const float RC_EPS = 0.01;
const float RC_PI = 3.14159265358979323846;

// Portable 2D->1D hash (mirrors CPU hash21) — sin-based for cheap CPU parity.
float rcHash21(vec2 c) {
  float s = sin(c.x * 127.1 + c.y * 311.7) * 43758.5453123;
  return s - floor(s);
}

// Cobble mound height at lattice coord p (cell units). Mirrors CPU heightAt().
float rcHeight(vec2 p, float moundAmp) {
  vec2 cell = floor(p);
  float jx = rcHash21(cell);
  float jy = rcHash21(cell + vec2(37.0, -17.0));
  float rad = 0.34 + 0.12 * rcHash21(cell + vec2(-5.0, 9.0));
  vec2 c = vec2(0.5) + (vec2(jx, jy) - 0.5) * 0.4;
  vec2 l = p - cell - c;
  float d = length(l);
  if (d >= rad) return 0.0;
  float k = d / rad;
  return moundAmp * 0.5 * (1.0 + cos(RC_PI * k));
}

void main() {
  vec2 fragCoord = patternFragCoord();
  float shortEdge = min(u_resolution.x, u_resolution.y);
  vec2 p = ((fragCoord - u_resolution * 0.5) / shortEdge) * u_cells;

  float hL = rcHeight(p - vec2(RC_EPS, 0.0), u_moundAmp);
  float hR = rcHeight(p + vec2(RC_EPS, 0.0), u_moundAmp);
  float hD = rcHeight(p - vec2(0.0, RC_EPS), u_moundAmp);
  float hU = rcHeight(p + vec2(0.0, RC_EPS), u_moundAmp);
  vec3 N = normalize(vec3(hL - hR, hD - hU, 2.0 * RC_EPS));

  // Sweeping light: azimuth from u_lightAngle, fixed elevation.
  float elevZ = 0.6;
  float horiz = sqrt(1.0 - elevZ * elevZ);
  vec3 L = vec3(cos(u_lightAngle) * horiz, sin(u_lightAngle) * horiz, elevZ);

  float diff = max(0.0, dot(N, L));
  float spec = pow(max(0.0, N.z), 16.0) * u_specStrength;
  float lit = min(1.0, 0.15 + diff + spec);

  float h = rcHeight(p, u_moundAmp);
  float t = clamp(h / u_moundAmp, 0.0, 1.0);
  float hf = t * float(PALETTE_SIZE - 1);

  vec3 rgb;
  if (u_modActive == 0.0) {
    // Static branch — hard bucket, must match CPU generate() exactly.
    int bucket = (t < 0.02) ? 0 : (1 + int(floor(hf)));
    bucket = clamp(bucket, 0, PALETTE_SIZE - 1);
    rgb = paletteRGB(bucket) * lit;
  } else {
    // Animated branch — smooth mix between adjacent height buckets.
    int i0 = clamp((t < 0.02) ? 0 : (1 + int(floor(hf))), 0, PALETTE_SIZE - 1);
    int i1 = clamp((t < 0.02) ? 0 : (1 + int(floor(hf)) + 1), 0, PALETTE_SIZE - 1);
    rgb = mix(paletteRGB(i0), paletteRGB(i1), fract(hf)) * lit;
  }

  outColor = vec4(rgb, 1.0);
}
