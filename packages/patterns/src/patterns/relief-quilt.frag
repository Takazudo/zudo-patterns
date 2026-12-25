// =============================================================================
//   relief-quilt — puffy quilted pillows as a shaded heightfield (animated)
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
//   NO TIME MATH IN THIS SHADER — motion comes from host-resolved u_puffPhase.
//
//   CPU/GPU PARITY:
//     When u_modActive == 0.0 the GPU output matches CPU generate() — both use
//     the same per-cell cosine dome, central-difference normal, and the same
//     parity+height palette-bucket selection (hard floor()).

// Cells across the short edge = quiltCells * granularity.
uniform float u_cells;

// Already-modulated puff phase (radians). Neutral = 0 → static output.
uniform float u_puffPhase;

// Structural sliders (seedRandomize:false, not modulatable). Pillow dome
// amplitude (default 0.6) and specular highlight strength (default 0.35)
// reproduce the old constants.
uniform float u_puffAmp;
uniform float u_specStrength;

const float RQ_EPS = 0.012;
const float RQ_PI = 3.14159265358979323846;

// Pillow dome height at lattice coord p (cell units). Mirrors CPU heightAt().
float rqHeight(vec2 p, float phase, float puffAmp) {
  vec2 g = p - floor(p) - 0.5;                  // offset from cell center
  float amp = puffAmp * (0.65 + 0.35 * cos(phase));
  float dome = cos(RQ_PI * g.x) * cos(RQ_PI * g.y);
  return amp * dome;
}

void main() {
  vec2 fragCoord = patternFragCoord();
  float shortEdge = min(u_resolution.x, u_resolution.y);
  vec2 p = ((fragCoord - u_resolution * 0.5) / shortEdge) * u_cells;

  float hL = rqHeight(p - vec2(RQ_EPS, 0.0), u_puffPhase, u_puffAmp);
  float hR = rqHeight(p + vec2(RQ_EPS, 0.0), u_puffPhase, u_puffAmp);
  float hD = rqHeight(p - vec2(0.0, RQ_EPS), u_puffPhase, u_puffAmp);
  float hU = rqHeight(p + vec2(0.0, RQ_EPS), u_puffPhase, u_puffAmp);
  vec3 N = normalize(vec3(hL - hR, hD - hU, 2.0 * RQ_EPS));

  vec3 L = vec3(0.4, 0.55, 0.73);
  float diff = max(0.0, dot(N, L));
  float spec = pow(max(0.0, N.z), 22.0) * u_specStrength;
  float lit = min(1.0, diff + spec);

  // Checkerboard cell parity → base palette index; dome height → +0..3 offset.
  float cellX = floor(p.x);
  float cellY = floor(p.y);
  float parity = mod(cellX + cellY, 2.0);
  float h = rqHeight(p, u_puffPhase, u_puffAmp);
  float t = clamp(h / u_puffAmp, 0.0, 1.0);
  int base = (parity < 0.5) ? 1 : 4;
  float hf = t * 3.0;

  vec3 rgb;
  if (u_modActive == 0.0) {
    // Static branch — hard bucket, must match CPU generate() exactly.
    int bucket = base + int(floor(hf));
    bucket = clamp(bucket, 0, PALETTE_SIZE - 1);
    rgb = paletteRGB(bucket) * lit;
  } else {
    // Animated branch — smooth mix across the height sub-buckets within a cell.
    int i0 = clamp(base + int(floor(hf)), 0, PALETTE_SIZE - 1);
    int i1 = clamp(base + int(floor(hf)) + 1, 0, PALETTE_SIZE - 1);
    rgb = mix(paletteRGB(i0), paletteRGB(i1), fract(hf)) * lit;
  }

  outColor = vec4(rgb, 1.0);
}
