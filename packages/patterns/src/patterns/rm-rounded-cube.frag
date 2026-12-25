// =============================================================================
//   rm-rounded-cube — raymarched rounded box rotating on 2 axes (animated)
//   GLSL Animated Patterns epic pgen#2522, batch 39 (raymarch SDF showcase)
// =============================================================================
//
//   User-source half of the assembled fragment shader. The shader loader
//   (packages/sdk/src/glsl/assemble.ts) prepends standard lib chunks
//   (precision, uniforms, transform, hash, noise2d, fbm, palette, helpers2) —
//   DO NOT redeclare. The `transform` chunk provides patternFragCoord() for
//   pixel-space coordinates. helpers2 provides rot2()/smin() (unused here).
//
//   Standard uniforms available (from lib/uniforms.glsl — listed for reference):
//     u_resolution, u_seed, u_palette[24], v_uv, outColor, u_modActive.
//     u_timeSec is available but MUST NOT be used for motion.
//
//   NO TIME MATH IN THIS SHADER — motion comes from host-resolved u_spinPhase.
//     The host (use-gpu-canvas) runs resolveModulatedParams BEFORE calling
//     buildUniforms, so u_spinPhase already holds the per-frame value.
//
//   TRUE SINGLE-PASS SPHERE TRACING:
//     Per-pixel camera ray (ro, rd); CAPPED march loop (RM_STEPS, const int);
//     SDF = sdRoundBox of a box rotated on 2 axes by u_spinPhase; normal by
//     6-tap gradient; shade Lambert + specular + rim, tinted by palette.
//     Background = palette[0].
//
//   CPU/GPU PARITY:
//     When u_modActive == 0.0 the GPU output must match the CPU generate()
//     output — both run the SAME march (same RM_STEPS, same SDF, same shading).
//     The u_modActive==0.0 static branch uses the raw shade; the modulated
//     branch may add a soft edge mix() for smoother animation.
//
//   Pattern-specific uniforms (bound JS-side by buildUniforms() in
//   rm-rounded-cube.ts). Uniform list MUST match buildUniforms()'s return.

// Scene scale = base extent * granularity (folded host-side).
uniform float u_scale;

// Already-modulated spin phase in radians (resolveModulatedParams ran host-side).
// Neutral = 0 → static output matching CPU generate() at spinPhase=0.
uniform float u_spinPhase;

// Structural sliders (seedRandomize:false, not modulatable). Threaded
// identically to generate(): box half-extent and corner-rounding radius, each
// multiplied by u_scale. Defaults (0.55 / 0.12) reproduce the old constants.
uniform float u_boxExtent;
uniform float u_cornerRadius;

const int RM_STEPS = 48;
const float RM_MAXDIST = 16.0;
const float RM_SURF = 0.001;

// 3D rotation about X then Y by the given angles (column-free, explicit).
vec3 rotXY(vec3 p, float ax, float ay) {
  float cx = cos(ax), sx = sin(ax);
  p = vec3(p.x, cx * p.y - sx * p.z, sx * p.y + cx * p.z);
  float cy = cos(ay), sy = sin(ay);
  p = vec3(cy * p.x + sy * p.z, p.y, -sy * p.x + cy * p.z);
  return p;
}

// Signed distance to a rounded box of half-extents b, corner radius r.
float sdRoundBox(vec3 p, vec3 b, float r) {
  vec3 q = abs(p) - b;
  return length(max(q, 0.0)) + min(max(q.x, max(q.y, q.z)), 0.0) - r;
}

// Scene SDF: a rounded box spun on 2 axes by spinPhase.
float sceneSDF(vec3 p, float scale, float phase, float boxExtent, float cornerRadius) {
  vec3 rp = rotXY(p, phase, phase * 0.7);
  return sdRoundBox(rp, vec3(boxExtent * scale), cornerRadius * scale);
}

vec3 calcNormal(vec3 p, float scale, float phase, float boxExtent, float cornerRadius) {
  vec2 e = vec2(0.0008, 0.0);
  return normalize(vec3(
    sceneSDF(p + e.xyy, scale, phase, boxExtent, cornerRadius) - sceneSDF(p - e.xyy, scale, phase, boxExtent, cornerRadius),
    sceneSDF(p + e.yxy, scale, phase, boxExtent, cornerRadius) - sceneSDF(p - e.yxy, scale, phase, boxExtent, cornerRadius),
    sceneSDF(p + e.yyx, scale, phase, boxExtent, cornerRadius) - sceneSDF(p - e.yyx, scale, phase, boxExtent, cornerRadius)
  ));
}

void main() {
  vec2 fragCoord = patternFragCoord();
  // Normalized device coords, aspect-correct, centered. Short edge -> 1 unit.
  vec2 uv = (fragCoord - u_resolution * 0.5) / min(u_resolution.x, u_resolution.y);

  // Fixed camera looking down -Z at the origin.
  vec3 ro = vec3(0.0, 0.0, 3.0);
  vec3 rd = normalize(vec3(uv, -1.5));

  // Sphere-trace the SDF with a CAPPED loop.
  float t = 0.0;
  float hit = 0.0;
  for (int i = 0; i < RM_STEPS; i++) {
    vec3 p = ro + rd * t;
    float d = sceneSDF(p, u_scale, u_spinPhase, u_boxExtent, u_cornerRadius);
    if (d < RM_SURF) { hit = 1.0; break; }
    t += d;
    if (t > RM_MAXDIST) break;
  }

  vec3 bg = paletteRGB(0);
  vec3 rgb = bg;

  if (hit > 0.5) {
    vec3 p = ro + rd * t;
    vec3 n = calcNormal(p, u_scale, u_spinPhase, u_boxExtent, u_cornerRadius);
    vec3 lightDir = normalize(vec3(0.6, 0.8, 0.5));
    float diff = max(dot(n, lightDir), 0.0);
    vec3 viewDir = normalize(ro - p);
    vec3 halfV = normalize(lightDir + viewDir);
    float spec = pow(max(dot(n, halfV), 0.0), 32.0);
    float rim = pow(1.0 - max(dot(n, viewDir), 0.0), 3.0);

    vec3 baseCol = paletteRGB(1);
    vec3 specCol = paletteRGB(3);
    vec3 rimCol = paletteRGB(5);
    vec3 shaded = baseCol * (0.18 + 0.82 * diff) + specCol * spec + rimCol * rim * 0.6;

    // §6 u_modActive gate: static branch = raw shade (byte-stable vs CPU);
    // modulated branch may soften the silhouette edge for smoother animation.
    if (u_modActive == 0.0) {
      rgb = shaded;
    } else {
      float edge = clamp(1.0 - t / RM_MAXDIST, 0.0, 1.0);
      rgb = mix(bg, shaded, smoothstep(0.0, 0.05, edge));
    }
  }

  outColor = vec4(rgb, 1.0);
}
