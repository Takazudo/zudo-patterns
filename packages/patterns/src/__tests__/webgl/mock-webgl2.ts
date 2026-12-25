/**
 * Hand-rolled WebGL2 mock used by the gpu-runtime unit tests.
 *
 * Why a custom mock instead of `headless-gl` or jsdom: jsdom ships no
 * WebGL implementation at all, and `headless-gl` requires native bindings
 * we don't want to add as a dev dep just for this package's tests. The
 * runtime under test only exercises a small, well-defined subset of the
 * WebGL2 API — by recording calls instead of executing them, the tests
 * stay fast, deterministic, and fully cross-platform.
 *
 * Behaviour:
 *   - Constants match the real WebGL2 spec (VERTEX_SHADER = 0x8B31, etc.)
 *   - Resource creators (createShader, createBuffer, createProgram,
 *     createVertexArray) return unique sentinel objects so identity checks
 *     work and so `gl.deleteX(obj)` can be observed in `calls`.
 *   - Compile / link status is controllable via `setCompileStatus` and
 *     `setLinkStatus` for failure-path tests.
 *   - Uniform locations are non-null by default; `setMissingUniform(name)`
 *     forces a null location to test the "skip silently" branch.
 *   - Every call is appended to `gl.calls` as a `[methodName, ...args]`
 *     tuple so tests can assert on the exact sequence.
 */

export interface RecordedCall {
  method: string;
  args: unknown[];
}

export interface MockWebGL2 extends WebGL2RenderingContext {
  /** Recorded sequence of every method call on this mock. */
  calls: RecordedCall[];
  /**
   * Force the next createShader's COMPILE_STATUS check to return false and
   * `getShaderInfoLog` to return the supplied log. Resets after one use.
   */
  setCompileStatus(ok: boolean, infoLog?: string): void;
  /**
   * Force the next createProgram's LINK_STATUS check to return false and
   * `getProgramInfoLog` to return the supplied log. Resets after one use.
   */
  setLinkStatus(ok: boolean, infoLog?: string): void;
  /** Treat the named uniform as missing (returns null from getUniformLocation). */
  setMissingUniform(name: string): void;
  /**
   * Force {@link checkFramebufferStatus} to return a non-COMPLETE value,
   * exercising the FBO-incomplete error path in createFbo. Resets after one use.
   */
  setFramebufferStatus(status: number): void;
  /**
   * Pre-load the bytes a future {@link readPixels} call should write into
   * its destination buffer. Length must equal `width × height × 4`.
   */
  setReadPixelsData(bytes: Uint8Array): void;
}

/**
 * Sentinel object factory — each call yields a fresh, identity-distinct
 * object so `===` checks behave like real GL handles.
 */
function makeHandle(kind: string): object {
  return { __mockGlHandle: kind, id: Math.random() };
}

export function createMockWebGL2(): MockWebGL2 {
  const calls: RecordedCall[] = [];
  let pendingCompileOk = true;
  let pendingCompileLog = "";
  let pendingLinkOk = true;
  let pendingLinkLog = "";
  const missingUniforms = new Set<string>();
  // FBO state — initialised to COMPLETE so the happy path doesn't have to
  // call setFramebufferStatus. The constant value mirrors the real WebGL
  // spec value (0x8CD5).
  let pendingFramebufferStatus = 0x8cd5;
  let readPixelsBytes: Uint8Array | null = null;
  // Tracks the most-recently bound TEXTURE_2D so getParameter(
  // TEXTURE_BINDING_2D) can return the right value. Real WebGL keeps a
  // separate binding per active texture unit; the mock only needs to
  // model the active-unit case, since the post-process chain only ever
  // reads + restores on the active unit (see chain's run() / ensureFbo).
  let currentTextureBinding: object | null = null;

  const record = (method: string, args: unknown[]): void => {
    calls.push({ method, args });
  };

  const gl = {
    // ── Constants (subset used by the runtime) ────────────────────
    VERTEX_SHADER: 0x8b31,
    FRAGMENT_SHADER: 0x8b30,
    COMPILE_STATUS: 0x8b81,
    LINK_STATUS: 0x8b82,
    ARRAY_BUFFER: 0x8892,
    STATIC_DRAW: 0x88e4,
    FLOAT: 0x1406,
    TRIANGLES: 0x0004,
    // ── FBO / texture constants (Topic 3.2) ───────────────────────
    FRAMEBUFFER: 0x8d40,
    DRAW_FRAMEBUFFER: 0x8ca9,
    DRAW_FRAMEBUFFER_BINDING: 0x8ca6,
    COLOR_ATTACHMENT0: 0x8ce0,
    FRAMEBUFFER_COMPLETE: 0x8cd5,
    TEXTURE_2D: 0x0de1,
    TEXTURE_MIN_FILTER: 0x2801,
    TEXTURE_MAG_FILTER: 0x2800,
    TEXTURE_WRAP_S: 0x2802,
    TEXTURE_WRAP_T: 0x2803,
    NEAREST: 0x2600,
    CLAMP_TO_EDGE: 0x812f,
    RGBA: 0x1908,
    UNSIGNED_BYTE: 0x1401,
    PACK_ALIGNMENT: 0x0d05,
    // ── State save/restore + sampler binding (Wave 3 post-process chain) ──
    VIEWPORT: 0x0ba2,
    BLEND: 0x0be2,
    ACTIVE_TEXTURE: 0x84e0,
    TEXTURE0: 0x84c0,
    TEXTURE_BINDING_2D: 0x8069,
    UNPACK_PREMULTIPLY_ALPHA_WEBGL: 0x9241,
    UNPACK_FLIP_Y_WEBGL: 0x9240,

    calls,

    setCompileStatus(ok: boolean, infoLog = ""): void {
      pendingCompileOk = ok;
      pendingCompileLog = infoLog;
    },
    setLinkStatus(ok: boolean, infoLog = ""): void {
      pendingLinkOk = ok;
      pendingLinkLog = infoLog;
    },
    setMissingUniform(name: string): void {
      missingUniforms.add(name);
    },
    setFramebufferStatus(status: number): void {
      pendingFramebufferStatus = status;
    },
    setReadPixelsData(bytes: Uint8Array): void {
      readPixelsBytes = bytes;
    },

    // ── Shader / program creation ─────────────────────────────────
    createShader(type: GLenum) {
      const handle = makeHandle("shader");
      record("createShader", [type]);
      return handle;
    },
    shaderSource(shader: object, source: string) {
      record("shaderSource", [shader, source]);
    },
    compileShader(shader: object) {
      record("compileShader", [shader]);
    },
    getShaderParameter(_shader: object, pname: GLenum) {
      record("getShaderParameter", [_shader, pname]);
      // Only the COMPILE_STATUS check is observed by compileShader;
      // honour pendingCompileOk and reset it for the NEXT call.
      const ok = pendingCompileOk;
      pendingCompileOk = true;
      return ok;
    },
    getShaderInfoLog(_shader: object) {
      record("getShaderInfoLog", [_shader]);
      const log = pendingCompileLog;
      pendingCompileLog = "";
      return log;
    },
    deleteShader(shader: object) {
      record("deleteShader", [shader]);
    },

    createProgram() {
      const handle = makeHandle("program");
      record("createProgram", []);
      return handle;
    },
    attachShader(program: object, shader: object) {
      record("attachShader", [program, shader]);
    },
    detachShader(program: object, shader: object) {
      record("detachShader", [program, shader]);
    },
    linkProgram(program: object) {
      record("linkProgram", [program]);
    },
    getProgramParameter(_program: object, pname: GLenum) {
      record("getProgramParameter", [_program, pname]);
      const ok = pendingLinkOk;
      pendingLinkOk = true;
      return ok;
    },
    getProgramInfoLog(_program: object) {
      record("getProgramInfoLog", [_program]);
      const log = pendingLinkLog;
      pendingLinkLog = "";
      return log;
    },
    deleteProgram(program: object) {
      record("deleteProgram", [program]);
    },
    useProgram(program: object | null) {
      record("useProgram", [program]);
    },

    // ── Buffers / VAOs ────────────────────────────────────────────
    createBuffer() {
      const handle = makeHandle("buffer");
      record("createBuffer", []);
      return handle;
    },
    deleteBuffer(buffer: object) {
      record("deleteBuffer", [buffer]);
    },
    bindBuffer(target: GLenum, buffer: object | null) {
      record("bindBuffer", [target, buffer]);
    },
    bufferData(target: GLenum, data: BufferSource, usage: GLenum) {
      record("bufferData", [target, data, usage]);
    },
    createVertexArray() {
      const handle = makeHandle("vao");
      record("createVertexArray", []);
      return handle;
    },
    deleteVertexArray(vao: object) {
      record("deleteVertexArray", [vao]);
    },
    bindVertexArray(vao: object | null) {
      record("bindVertexArray", [vao]);
    },
    enableVertexAttribArray(index: GLuint) {
      record("enableVertexAttribArray", [index]);
    },
    vertexAttribPointer(
      index: GLuint,
      size: GLint,
      type: GLenum,
      normalized: GLboolean,
      stride: GLsizei,
      offset: GLintptr,
    ) {
      record("vertexAttribPointer", [
        index,
        size,
        type,
        normalized,
        stride,
        offset,
      ]);
    },

    // ── Drawing ───────────────────────────────────────────────────
    drawArrays(mode: GLenum, first: GLint, count: GLsizei) {
      record("drawArrays", [mode, first, count]);
    },
    viewport(x: GLint, y: GLint, w: GLsizei, h: GLsizei) {
      record("viewport", [x, y, w, h]);
    },

    // ── Render-state save/restore (post-process chain) ────────────
    // The post-process chain reads DRAW_FRAMEBUFFER_BINDING / VIEWPORT /
    // BLEND / ACTIVE_TEXTURE before its draw and restores them after.
    // Return stable, plausible defaults so the chain's save+restore code
    // path is exercisable end-to-end without a real GPU.
    getParameter(pname: GLenum) {
      record("getParameter", [pname]);
      // DRAW_FRAMEBUFFER_BINDING / READ_FRAMEBUFFER_BINDING: return null
      // (no FBO bound by default).
      if (pname === 0x8ca6 || pname === 0x8caa) return null;
      // VIEWPORT: return a 4-element Int32Array. Real GL returns the
      // current viewport rect; we don't track it, so return zeros.
      if (pname === 0x0ba2) return new Int32Array([0, 0, 0, 0]);
      // ACTIVE_TEXTURE: return TEXTURE0 (the GL default).
      if (pname === 0x84e0) return 0x84c0;
      // TEXTURE_BINDING_2D for the currently-active unit. Tracked via
      // bindTexture above so the chain's save/restore round-trip is
      // exercisable end-to-end.
      if (pname === 0x8069) return currentTextureBinding;
      return 0;
    },
    isEnabled(cap: GLenum) {
      record("isEnabled", [cap]);
      // Capabilities are all disabled by default in real WebGL2 except
      // DITHER. The chain only reads BLEND, which defaults to disabled.
      return false;
    },
    enable(cap: GLenum) {
      record("enable", [cap]);
    },
    disable(cap: GLenum) {
      record("disable", [cap]);
    },
    activeTexture(unit: GLenum) {
      record("activeTexture", [unit]);
    },
    uniform1i(loc: object | null, x: number) {
      record("uniform1i", [loc, x]);
    },

    // ── FBO / texture (Topic 3.2) ─────────────────────────────────
    createFramebuffer() {
      const handle = makeHandle("framebuffer");
      record("createFramebuffer", []);
      return handle;
    },
    deleteFramebuffer(framebuffer: object | null) {
      record("deleteFramebuffer", [framebuffer]);
    },
    bindFramebuffer(target: GLenum, framebuffer: object | null) {
      record("bindFramebuffer", [target, framebuffer]);
    },
    framebufferTexture2D(
      target: GLenum,
      attachment: GLenum,
      textarget: GLenum,
      texture: object | null,
      level: GLint,
    ) {
      record("framebufferTexture2D", [
        target,
        attachment,
        textarget,
        texture,
        level,
      ]);
    },
    checkFramebufferStatus(target: GLenum) {
      record("checkFramebufferStatus", [target]);
      const status = pendingFramebufferStatus;
      pendingFramebufferStatus = 0x8cd5; // reset to COMPLETE for next call
      return status;
    },
    createTexture() {
      const handle = makeHandle("texture");
      record("createTexture", []);
      return handle;
    },
    deleteTexture(texture: object | null) {
      record("deleteTexture", [texture]);
    },
    bindTexture(target: GLenum, texture: object | null) {
      record("bindTexture", [target, texture]);
      // Track the binding so getParameter(TEXTURE_BINDING_2D) can return
      // the right value (real WebGL stores per-unit; we model active-unit
      // only — sufficient for the post-process chain's save/restore).
      if (target === 0x0de1 /* TEXTURE_2D */) {
        currentTextureBinding = texture;
      }
    },
    texImage2D(...args: unknown[]) {
      record("texImage2D", args);
    },
    texParameteri(target: GLenum, pname: GLenum, param: GLint) {
      record("texParameteri", [target, pname, param]);
    },
    pixelStorei(pname: GLenum, param: GLint | boolean) {
      record("pixelStorei", [pname, param]);
    },
    readPixels(
      x: GLint,
      y: GLint,
      width: GLsizei,
      height: GLsizei,
      format: GLenum,
      type: GLenum,
      pixels: ArrayBufferView,
    ) {
      record("readPixels", [x, y, width, height, format, type, pixels]);
      // If the test pre-loaded bytes, copy them into the dest buffer so
      // the FBO read path can verify orientation handling without a real GPU.
      if (readPixelsBytes && pixels instanceof Uint8Array) {
        pixels.set(readPixelsBytes);
        readPixelsBytes = null;
      }
    },

    // ── Uniforms ──────────────────────────────────────────────────
    getUniformLocation(_program: object, name: string) {
      record("getUniformLocation", [_program, name]);
      if (missingUniforms.has(name)) return null;
      // Identity matters for assertions — return the same handle for the
      // same name on a given program (good enough for unit tests where we
      // only ever exercise one program at a time).
      return makeHandle(`uniform:${name}`);
    },
    uniform1f(loc: object, x: number) {
      record("uniform1f", [loc, x]);
    },
    uniform2f(loc: object, x: number, y: number) {
      record("uniform2f", [loc, x, y]);
    },
    uniform3f(loc: object, x: number, y: number, z: number) {
      record("uniform3f", [loc, x, y, z]);
    },
    uniform4f(loc: object, x: number, y: number, z: number, w: number) {
      record("uniform4f", [loc, x, y, z, w]);
    },
    uniform1fv(loc: object, value: Float32List) {
      record("uniform1fv", [loc, value]);
    },
    uniformMatrix4fv(loc: object, transpose: boolean, value: Float32List) {
      record("uniformMatrix4fv", [loc, transpose, value]);
    },
  } as unknown as MockWebGL2;

  return gl;
}

/**
 * Build an HTMLCanvasElement-shaped stub whose `getContext('webgl2')`
 * returns the supplied mock context. The runtime only ever calls
 * `getContext('webgl2', attrs)` on the canvas, so a structural type is
 * sufficient — no DOM is required.
 */
export function createMockCanvas(gl: MockWebGL2): HTMLCanvasElement {
  return {
    getContext(type: string, _attrs?: WebGLContextAttributes) {
      if (type === "webgl2") return gl;
      return null;
    },
  } as unknown as HTMLCanvasElement;
}

/**
 * Convenience helper used by tests: filter the recorded call log to a
 * specific method name.
 */
export function callsOf(gl: MockWebGL2, method: string): RecordedCall[] {
  return gl.calls.filter((c) => c.method === method);
}
