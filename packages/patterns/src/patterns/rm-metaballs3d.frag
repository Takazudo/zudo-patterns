// =============================================================================
//   rm-metaballs3d — raymarched smin-blended orbiting spheres (animated)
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
//   NO TIME MATH IN THIS SHADER — motion comes from host-resolved u_orbitPhase.
//
//   TRUE SINGLE-PASS SPHERE TRACING:
//     Per-pixel ray; CAPPED march (RM_STEPS const int); SDF = 4 spheres orbiting
//     the origin, fused with smin (metaball blend) by u_orbitPhase. 6-tap
//     normal; Lambert + specular + rim, palette-tinted. Background = palette[0].
//
//   CPU/GPU PARITY:
//     u_modActive == 0.0 → raw shade matching CPU generate() (same march, same
//     ball positions at orbitPhase=0).
//
//   Pattern-specific uniforms (bound by buildUniforms() in rm-metaballs3d.ts).

// Scene scale = base orbit radius * granularity (folded host-side).
uniform float u_scale;

// Already-modulated orbit phase in radians. Neutral = 0 → static output.
uniform float u_orbitPhase;

// Structural sliders (seedRandomize:false, not modulatable). Threaded
// identically to generate(): ball count (capped at MB_MAX_COUNT via an
// `i >= count` break), ball radius (× u_scale) and smin fusion width (× u_scale).
// Defaults (4 / 0.32 / 0.35) reproduce the old constants.
uniform float u_ballCount;
uniform float u_ballRadius;
uniform float u_blendWidth;

const int RM_STEPS = 48;
const float RM_MAXDIST = 16.0;
const float RM_SURF = 0.001;
const float HELPERS2_TAU = 6.28318530717958647692;

// Loop cap — MUST equal MB_MAX_COUNT in rm-metaballs3d.ts (the JS-side clamp).
const int MB_MAX_COUNT = 8;

float sdSphere(vec3 p, vec3 c, float r) { return length(p - c) - r; }

// ballCount spheres orbiting the origin at evenly-spaced angular offsets,
// fused by smin. The for-loop is const-bounded (GLSL ES requirement) and broken
// early at i >= ballCount so it matches the CPU `for (i < ballCount)` loop.
float sceneSDF(vec3 p, float scale, float phase, float ballCount, float ballRadius, float blendWidth) {
  float orbit = 0.55 * scale;        // orbit radius
  float br = ballRadius * scale;     // ball radius
  float k = blendWidth * scale;      // smin blend width (metaball fusion)
  int n = int(ballCount);

  float d = 1e9;
  for (int i = 0; i < MB_MAX_COUNT; i++) {
    if (i >= n) break;
    float a = phase + float(i) * (HELPERS2_TAU / ballCount);
    // Tilt each orbit plane slightly differently for a 3D tumble.
    vec3 c = vec3(
      orbit * cos(a),
      orbit * sin(a) * 0.6,
      orbit * sin(a * 1.3) * 0.8
    );
    float ds = sdSphere(p, c, br);
    d = (i == 0) ? ds : smin(d, ds, k);
  }
  return d;
}

vec3 calcNormal(vec3 p, float scale, float phase, float ballCount, float ballRadius, float blendWidth) {
  vec2 e = vec2(0.0008, 0.0);
  return normalize(vec3(
    sceneSDF(p + e.xyy, scale, phase, ballCount, ballRadius, blendWidth) - sceneSDF(p - e.xyy, scale, phase, ballCount, ballRadius, blendWidth),
    sceneSDF(p + e.yxy, scale, phase, ballCount, ballRadius, blendWidth) - sceneSDF(p - e.yxy, scale, phase, ballCount, ballRadius, blendWidth),
    sceneSDF(p + e.yyx, scale, phase, ballCount, ballRadius, blendWidth) - sceneSDF(p - e.yyx, scale, phase, ballCount, ballRadius, blendWidth)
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
    float d = sceneSDF(p, u_scale, u_orbitPhase, u_ballCount, u_ballRadius, u_blendWidth);
    if (d < RM_SURF) { hit = 1.0; break; }
    t += d;
    if (t > RM_MAXDIST) break;
  }

  vec3 bg = paletteRGB(0);
  vec3 rgb = bg;

  if (hit > 0.5) {
    vec3 p = ro + rd * t;
    vec3 n = calcNormal(p, u_scale, u_orbitPhase, u_ballCount, u_ballRadius, u_blendWidth);
    vec3 lightDir = normalize(vec3(0.6, 0.8, 0.5));
    float diff = max(dot(n, lightDir), 0.0);
    vec3 viewDir = normalize(ro - p);
    vec3 halfV = normalize(lightDir + viewDir);
    float spec = pow(max(dot(n, halfV), 0.0), 32.0);
    float rim = pow(1.0 - max(dot(n, viewDir), 0.0), 3.0);

    vec3 baseCol = paletteRGB(3);
    vec3 specCol = paletteRGB(1);
    vec3 rimCol = paletteRGB(6);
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
