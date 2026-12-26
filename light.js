/* Two MapLibre custom layers that share one set of building meshes.
   ground: flattens every building along the sun's rays, so street shadows are exact at any time.
   city:   draws the 3D buildings, with a shadow map deciding which walls and roofs the sun reaches. */
const Light = (() => {
  let gl, map, P = {}, mask, depth, empty;
  const meshes = new Map(), SM = 4096;
  const sun = { alt: 0.1, dir: [0, 0, 1], on: 1, light: [1, 1, 1], shade: [.6, .6, .8] };
  let draw = [], sunM = new Float32Array(16), view = new Float32Array(16);

  const VS = {
    flat: `#version 300 es
      layout(location=0) in vec3 p; uniform mat4 m; uniform vec2 k;
      void main(){ gl_Position = m*vec4(p.xy + k*p.z, 0., 1.); }`,
    depth: `#version 300 es
      layout(location=0) in vec3 p; uniform mat4 m; void main(){ gl_Position = m*vec4(p,1.); }`,
    quad: `#version 300 es
      out vec2 uv; void main(){ vec2 c = vec2(gl_VertexID&1, gl_VertexID>>1); uv=c; gl_Position=vec4(c*2.-1.,0.,1.); }`,
    city: `#version 300 es
      layout(location=0) in vec3 p; layout(location=1) in vec3 n; uniform mat4 m, s; uniform vec3 L;
      out vec3 N; out vec3 S; out float h;
      void main(){ N=n; h=p.z; vec4 q=s*vec4(p+n*1.4+L*.6,1.); S=q.xyz*.5+.5; gl_Position=m*vec4(p,1.); }`
  };
  const FS = {
    flat: `#version 300 es
      precision mediump float; out vec4 o; void main(){ o=vec4(1.); }`,
    depth: `#version 300 es
      precision mediump float; void main(){}`,
    quad: `#version 300 es
      precision highp float; in vec2 uv; uniform sampler2D t; uniform vec2 px; uniform float on; uniform vec3 light, shade; out vec4 o;
      void main(){ float s=texture(t,uv).r*.36;
        s+=.16*(texture(t,uv+px*vec2(1,.4)).r+texture(t,uv+px*vec2(-1,-.4)).r+texture(t,uv+px*vec2(-.4,1)).r+texture(t,uv+px*vec2(.4,-1)).r);
        o=vec4(mix(shade, mix(light,shade,s), on),1.); }`,
    city: `#version 300 es
      precision highp float; precision highp sampler2DShadow;
      in vec3 N; in vec3 S; in float h; uniform sampler2DShadow t; uniform vec3 L, light, shade; uniform float on; out vec4 o;
      void main(){ vec3 n=normalize(N); float d=dot(n,L), v=1.;
        if(all(greaterThan(S,vec3(0.)))&&all(lessThan(S,vec3(1.)))){ v=0.; float e=.75/${SM}.;
          v+=texture(t,S+vec3(e,e,0.)); v+=texture(t,S+vec3(-e,e,0.)); v+=texture(t,S+vec3(e,-e,0.)); v+=texture(t,S+vec3(-e,-e,0.)); v/=4.; }
        v*=smoothstep(0.,.03,d)*on;
        vec3 cool=shade*(n.z>.5?1.04:.80+.10*n.x-.06*n.y)*(.82+.18*clamp(h/28.,0.,1.));
        vec3 warm=light*(.92+.14*max(d,0.));
        o=vec4(mix(cool,warm,v)*vec3(.99,.965,.93),1.); }`
  };

  function program(name) {
    const p = gl.createProgram();
    for (const [type, src] of [[gl.VERTEX_SHADER, VS[name]], [gl.FRAGMENT_SHADER, FS[name]]]) {
      const s = gl.createShader(type);
      gl.shaderSource(s, src.trim()); gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(name + ': ' + gl.getShaderInfoLog(s));
      gl.attachShader(p, s);
    }
    gl.linkProgram(p);
    const u = {};
    for (let i = 0; i < gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS); i++) { const a = gl.getActiveUniform(p, i); u[a.name] = gl.getUniformLocation(p, a.name); }
    return { p, u };
  }
  function target(w, h, isDepth) {
    const tex = gl.createTexture(), fb = gl.createFramebuffer();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    if (isDepth) {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.DEPTH_COMPONENT24, w, h, 0, gl.DEPTH_COMPONENT, gl.UNSIGNED_INT, null);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_MODE, gl.COMPARE_REF_TO_TEXTURE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_FUNC, gl.LEQUAL);
    } else gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, w, h, 0, gl.RED, gl.UNSIGNED_BYTE, null);
    for (const k of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, k, gl.LINEAR);
    for (const k of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, k, gl.CLAMP_TO_EDGE);
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, isDepth ? gl.DEPTH_ATTACHMENT : gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    if (isDepth) { gl.drawBuffers([gl.NONE]); gl.readBuffer(gl.NONE); }
    return { tex, fb, w, h };
  }
  const mul = (a, b) => { const o = new Float64Array(16); for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) for (let k = 0; k < 4; k++) o[c * 4 + r] += a[k * 4 + r] * b[c * 4 + k]; return o; };
  const toView = m => new Float32Array(mul(m, [NYC.u, 0, 0, 0, 0, NYC.u, 0, 0, 0, 0, NYC.u, 0, NYC.ox, NYC.oy, 0, 1]));

  function sunMatrix() {
    const [lx, ly, lz] = sun.dir, c = map.getCenter(), [cx, cy] = toLocal(c.lng, c.lat);
    const px = 40075016.7 * Math.cos(c.lat * Math.PI / 180) / (512 * 2 ** map.getZoom());
    const cv = map.getCanvas(), R = Math.min(3200, Math.max(350, px * Math.hypot(cv.clientWidth, cv.clientHeight) * .5 * (1 + map.getPitch() / 45)));
    const H = Math.hypot(lx, ly) || 1e-6, rx = -ly / H, ry = lx / H;                       // across the light
    const ux = -lx / H * lz, uy = -ly / H * lz, uz = H;                                    // up, seen from the sun
    const low = -R * lz, high = R * lz + 460 * H, far = 9000, cr = cx * rx + cy * ry, cu = cx * ux + cy * uy, cl = cx * lx + cy * ly;
    const a = 1 / R, b = 2 / (high - low), d = -1 / far;
    return new Float32Array([rx * a, ux * b, lx * d, 0, ry * a, uy * b, ly * d, 0, 0, uz * b, lz * d, 0, -cr * a, -cu * b - (high + low) / (high - low), -cl * d, 1]);
  }
  const each = () => { for (const k of draw) { const m = meshes.get(k); if (m) { gl.bindVertexArray(m.vao); gl.drawElements(gl.TRIANGLES, m.count, gl.UNSIGNED_INT, 0); } } gl.bindVertexArray(null); };
  const plain = () => { gl.disable(gl.CULL_FACE); gl.disable(gl.STENCIL_TEST); gl.disable(gl.SCISSOR_TEST); gl.disable(gl.BLEND); gl.colorMask(true, true, true, true); };

  const ground = {
    id: 'ground-light', type: 'custom', renderingMode: '2d',
    onAdd(m, g) {
      map = m; gl = g;
      if (!(gl instanceof WebGL2RenderingContext)) throw new Error('WebGL 2 is needed');
      for (const k in VS) P[k] = program(k);
      empty = gl.createVertexArray(); depth = target(SM, SM, true);
    },
    prerender(g, matrix) {
      const w = gl.drawingBufferWidth, h = gl.drawingBufferHeight;
      if (!mask || mask.w !== w || mask.h !== h) { if (mask) { gl.deleteTexture(mask.tex); gl.deleteFramebuffer(mask.fb); } mask = target(w, h, false); }
      view = toView(matrix); plain();
      gl.bindFramebuffer(gl.FRAMEBUFFER, mask.fb); gl.viewport(0, 0, w, h);
      gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT);
      if (sun.on <= 0) return;
      gl.disable(gl.DEPTH_TEST); gl.useProgram(P.flat.p);
      const t = Math.min(200, 1 / Math.tan(Math.max(sun.alt, .003))), H = Math.hypot(sun.dir[0], sun.dir[1]) || 1;
      gl.uniformMatrix4fv(P.flat.u.m, false, view); gl.uniform2f(P.flat.u.k, -sun.dir[0] / H * t, -sun.dir[1] / H * t);
      each();
      sunM = sunMatrix();
      gl.bindFramebuffer(gl.FRAMEBUFFER, depth.fb); gl.viewport(0, 0, SM, SM);
      gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LEQUAL); gl.depthMask(true); gl.depthRange(0, 1); gl.clearDepth(1); gl.clear(gl.DEPTH_BUFFER_BIT);
      gl.useProgram(P.depth.p); gl.uniformMatrix4fv(P.depth.u.m, false, sunM);
      each();
    },
    render() {
      plain(); gl.disable(gl.DEPTH_TEST); gl.enable(gl.BLEND); gl.blendEquation(gl.FUNC_ADD); gl.blendFunc(gl.DST_COLOR, gl.ZERO);
      const { p, u } = P.quad; gl.useProgram(p); gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, mask.tex);
      gl.uniform1i(u.t, 0); gl.uniform2f(u.px, 1 / mask.w, 1 / mask.h); gl.uniform1f(u.on, sun.on);
      gl.uniform3fv(u.light, sun.light); gl.uniform3fv(u.shade, sun.shade);
      gl.bindVertexArray(empty); gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4); gl.bindVertexArray(null);
    }
  };
  const city = {
    id: 'city', type: 'custom', renderingMode: '3d',
    render() {
      plain(); gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LEQUAL); gl.depthMask(true); gl.depthRange(0, 1); gl.clearDepth(1); gl.clear(gl.DEPTH_BUFFER_BIT);
      const { p, u } = P.city; gl.useProgram(p); gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, depth.tex);
      gl.uniform1i(u.t, 0); gl.uniformMatrix4fv(u.m, false, view); gl.uniformMatrix4fv(u.s, false, sunM);
      gl.uniform3fv(u.L, sun.dir); gl.uniform1f(u.on, sun.on); gl.uniform3fv(u.light, sun.light); gl.uniform3fv(u.shade, sun.shade);
      each();
    }
  };

  return {
    ground, city, sun, meshes,
    add(key, buf, idx, count) {
      const vao = gl.createVertexArray(), vb = gl.createBuffer(), ib = gl.createBuffer();
      gl.bindVertexArray(vao);
      gl.bindBuffer(gl.ARRAY_BUFFER, vb); gl.bufferData(gl.ARRAY_BUFFER, buf, gl.STATIC_DRAW);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ib); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, idx, gl.STATIC_DRAW);
      gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 16, 0);
      gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 3, gl.BYTE, true, 16, 12);
      gl.bindVertexArray(null); gl.bindBuffer(gl.ARRAY_BUFFER, null);
      map.painter.context.setDirty();
      meshes.set(key, { vao, vb, ib, count });
    },
    drop(key) { const m = meshes.get(key); if (!m) return; gl.deleteVertexArray(m.vao); gl.deleteBuffer(m.vb); gl.deleteBuffer(m.ib); meshes.delete(key); },
    show(keys) { draw = keys; },
    /* Screen position of a local point, or null when it is behind the camera */
    project(x, y, z) {
      const c = [0, 1, 3].map(r => view[r] * x + view[4 + r] * y + view[8 + r] * z + view[12 + r]), cv = map.getCanvas();
      return c[2] > 0 ? [(c[0] / c[2] + 1) / 2 * cv.clientWidth, (1 - c[1] / c[2]) / 2 * cv.clientHeight] : null;
    }
  };
})();
