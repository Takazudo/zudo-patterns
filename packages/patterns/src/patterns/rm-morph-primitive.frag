// =============================================================================
//   rm-morph-primitive — raymarched sphere↔box↔octahedron morph (animated)
//   GLSL Animated Patterns epic pgen#2522, batch 39 (raymarch SDF showcase)
// =============================================================================
//
//   User-source half of the assembled fragment shader. The shader loader
//   (packages/sdk/src/glsl/assemble.ts) prepends standard lib chunks
//   (precision, uniforms, transform, hash, noise2d, fbm, palette, helpers2) —
//   DO NOT redeclare. helpers2 provides rot2()/smin(). transform provides
//   patternFragCoord().
//
//   Standard uniforms available (from lib/uniforms.glsl — listed for reference):
//     u_resolution, u_seed, u_palette[24], v_uv, outColor, u_modActive.
//     u_timeSec is available but MUST NOT be used for motion.
//
//   NO TIME MATH IN THIS SHADER — motion comes from host-resolved u_morphPhase.
//
//   TRUE SINGLE-PASS SPHERE TRACING:
//     Per-pixel ray; CAPPED march (RM_STEPS const int); SDF = a sphere, box and
//     octahedron mixed by a morph weight derived from u_morphPhase (smin blends
//     adjacent primitives for a soft transition). 6-tap normal; Lambert +
//     specular + rim, palette-tinted. Background = palette[0].
//
//   CPU/GPU PARITY:
//     u_modActive == 0.0 → raw shade matching CPU generate() (same march, same
//     morph weights at morphPhase=0).
//
//   Pattern-specific uniforms (bound by buildUniforms() in rm-morph-primitive.ts).

// Scene scale = base extent * granularity (folded host-side).
uniform float u_scale;

// Already-modulated morph phase in radians. Neutral = 0 → static (sphere) output.
uniform float u_morphPhase;

// Structural sliders (seedRandomize:false, not modulatable). Threaded
// identically to generate(): the three morph-target primitive sizes (× u_scale)
// and the smin blend width. Defaults (0.6 / 0.5 / 0.85 / 0.25) reproduce the
// old constants.
uniform float u_sphereRadius;
uniform float u_boxRadius;
uniform float u_octaRadius;
uniform float u_morphBlend;

const int RM_STEPS = 48;
const float RM_MAXDIST = 16.0;
const float RM_SURF = 0.001;

float sdSphere(vec3 p, float r) { return length(p) - r; }

float sdBox(vec3 p, vec3 b) {
  vec3 q = abs(p) - b;
  return length(max(q, 0.0)) + min(max(q.x, max(q.y, q.z)), 0.0);
}

float sdOctahedron(vec3 p, float s) {
  p = abs(p);
  return (p.x + p.y + p.z - s) * 0.57735027;
}

// Morph weight cycles 0→1→2→0 over the phase; mix sphere/box/octahedron.
float sceneSDF(vec3 p, float scale, float phase, float sphereRadius, float boxRadius, float octaRadius, float morphBlend) {
  // m ∈ [0,1): position within the 3-stage morph cycle.
  float m = fract(phase / 6.28318530717958647692);
  float seg = m * 3.0;            // [0,3)
  float ssph = sdSphere(p, sphereRadius * scale);
  float sbox = sdBox(p, vec3(boxRadius * scale));
  float soct = sdOctahedron(p, octaRadius * scale);

  // Blend the two primitives bracketing the current segment with smin so the
  // transition is soft rather than a hard interface.
  float a, b, w;
  if (seg < 1.0) { a = ssph; b = sbox; w = seg; }
  else if (seg < 2.0) { a = sbox; b = soct; w = seg - 1.0; }
  else { a = soct; b = ssph; w = seg - 2.0; }
  float lin = mix(a, b, w);
  float soft = smin(a, b, morphBlend * scale);
  // Bias toward the soft blend mid-transition, linear at the endpoints.
  float blendAmt = 4.0 * w * (1.0 - w);
  return mix(lin, soft, blendAmt);
}

vec3 calcNormal(vec3 p, float scale, float phase, float sphereRadius, float boxRadius, float octaRadius, float morphBlend) {
  vec2 e = vec2(0.0008, 0.0);
  return normalize(vec3(
    sceneSDF(p + e.xyy, scale, phase, sphereRadius, boxRadius, octaRadius, morphBlend) - sceneSDF(p - e.xyy, scale, phase, sphereRadius, boxRadius, octaRadius, morphBlend),
    sceneSDF(p + e.yxy, scale, phase, sphereRadius, boxRadius, octaRadius, morphBlend) - sceneSDF(p - e.yxy, scale, phase, sphereRadius, boxRadius, octaRadius, morphBlend),
    sceneSDF(p + e.yyx, scale, phase, sphereRadius, boxRadius, octaRadius, morphBlend) - sceneSDF(p - e.yyx, scale, phase, sphereRadius, boxRadius, octaRadius, morphBlend)
  ));
}

void main() {
  vec2 fragCoord = patternFragCoord();
  vec2 uv = (fragCoord - u_resolution * 0.5) / min(u_resolution.x, u_resolution.y);

  vec3 ro = vec3(0.0, 0.0, 3.0);
  vec3 rd = normalize(vec3(uv, -1.5));

  float t = 0.0;
  float hit = 0.0;
  for (int i = 0; i < RM_STEPS; i++) {
    vec3 p = ro + rd * t;
    float d = sceneSDF(p, u_scale, u_morphPhase, u_sphereRadius, u_boxRadius, u_octaRadius, u_morphBlend);
    if (d < RM_SURF) { hit = 1.0; break; }
    t += d;
    if (t > RM_MAXDIST) break;
  }

  vec3 bg = paletteRGB(0);
  vec3 rgb = bg;

  if (hit > 0.5) {
    vec3 p = ro + rd * t;
    vec3 n = calcNormal(p, u_scale, u_morphPhase, u_sphereRadius, u_boxRadius, u_octaRadius, u_morphBlend);
    vec3 lightDir = normalize(vec3(0.6, 0.8, 0.5));
    float diff = max(dot(n, lightDir), 0.0);
    vec3 viewDir = normalize(ro - p);
    vec3 halfV = normalize(lightDir + viewDir);
    float spec = pow(max(dot(n, halfV), 0.0), 32.0);
    float rim = pow(1.0 - max(dot(n, viewDir), 0.0), 3.0);

    vec3 baseCol = paletteRGB(1);
    vec3 specCol = paletteRGB(5);
    vec3 rimCol = paletteRGB(7);
    vec3 shaded = baseCol * (0.18 + 0.82 * diff) + specCol * spec + rimCol * rim * 0.6;

    if (u_modActive == 0.0) {
      rgb = shaded;
    } else {
      float edge = clamp(1.0 - t / RM_MAXDIST, 0.0, 1.0);
      rgb = mix(bg, shaded, smoothstep(0.0, 0.05, edge));
    }
  }

  outColor = vec4(rgb, 1.0);
}
