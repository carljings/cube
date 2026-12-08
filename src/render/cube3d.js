// Three.js 渲染：26 个圆角小块 + 54 张贴纸。转层动画结束后，按几何模型（已与 cubing.js 逐块对照）把小块摆回精确位置。
import {
  WebGLRenderer, Scene, PerspectiveCamera, Group, Object3D, Mesh, MeshPhysicalMaterial, MeshBasicMaterial, ShapeGeometry, Shape,
  PlaneGeometry, CanvasTexture, Color, Matrix4, Vector3, Quaternion, Spherical, PMREMGenerator, DirectionalLight, HemisphereLight,
  NeutralToneMapping, SRGBColorSpace, MathUtils, Raycaster, Vector2,
} from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { RoundedBoxGeometry } from "three/examples/jsm/geometries/RoundedBoxGeometry.js";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import { PIECES, FACE_NORMAL, FACE_COLOR, GeoCube, moveSpec } from "./geometry.js";

const GREY = new Color("#2f3646");
const DEG = Math.PI / 180;
export const CAM_PRESETS = {
  home: { theta: 34, phi: 58 },
  bottom: { theta: 28, phi: 118 },
  side: { theta: 38, phi: 72 },
  top: { theta: 26, phi: 40 },
  left: { theta: -42, phi: 74 },
  right: { theta: 44, phi: 74 },
  front: { theta: 14, phi: 56 },
};

function roundedSquare(size, r) {
  const s = size / 2;
  const sh = new Shape();
  sh.moveTo(-s + r, -s);
  sh.lineTo(s - r, -s); sh.quadraticCurveTo(s, -s, s, -s + r);
  sh.lineTo(s, s - r); sh.quadraticCurveTo(s, s, s - r, s);
  sh.lineTo(-s + r, s); sh.quadraticCurveTo(-s, s, -s, s - r);
  sh.lineTo(-s, -s + r); sh.quadraticCurveTo(-s, -s, -s + r, -s);
  return new ShapeGeometry(sh, 6);
}
function shadowTexture() {
  const c = document.createElement("canvas");
  c.width = c.height = 256;
  const g = c.getContext("2d");
  const grd = g.createRadialGradient(128, 128, 10, 128, 128, 128);
  grd.addColorStop(0, "rgba(0,0,0,0.55)");
  grd.addColorStop(0.5, "rgba(0,0,0,0.22)");
  grd.addColorStop(1, "rgba(0,0,0,0)");
  g.fillStyle = grd; g.fillRect(0, 0, 256, 256);
  const t = new CanvasTexture(c);
  t.colorSpace = SRGBColorSpace;
  return t;
}
const ease = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);

export class CubeView {
  constructor(container, { onUserOrbit } = {}) {
    this.container = container;
    this.renderer = new WebGLRenderer({ antialias: true, alpha: true, powerPreference: "high-performance" });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.outputColorSpace = SRGBColorSpace;
    // Neutral（Khronos PBR Neutral）色调映射：高光处不明显发灰，贴纸颜色保持饱和
    this.renderer.toneMapping = NeutralToneMapping;
    this.renderer.toneMappingExposure = 0.92;
    this.renderer.domElement.className = "cube-canvas";
    container.appendChild(this.renderer.domElement);

    this.scene = new Scene();
    this.camera = new PerspectiveCamera(30, 1, 0.1, 100);
    const pmrem = new PMREMGenerator(this.renderer);
    this.scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    // 环境反射只做点缀：强度过高会让光亮贴纸整体发白
    this.scene.environmentIntensity = 0.26;
    const key = new DirectionalLight(0xffffff, 2.0); key.position.set(5, 8, 7); this.scene.add(key);
    const fill = new DirectionalLight(0xdfe8ff, 0.95); fill.position.set(-6, 2, 7); this.scene.add(fill);
    // 不加左后方的轮廓光：常用视角下它会在顶面反射成蓝白高光，让红色发粉、变灰的贴纸发亮，影响辨色
    const under = new DirectionalLight(0xbfd0ff, 0.55); under.position.set(2, -8, 3); this.scene.add(under);
    this.scene.add(new HemisphereLight(0xffffff, 0x1b2333, 0.5));

    this.root = new Group();
    this.scene.add(this.root);
    this.pivot = new Object3D();
    this.root.add(this.pivot);

    // 小块与贴纸
    const body = new RoundedBoxGeometry(0.955, 0.955, 0.955, 3, 0.11);
    const bodyMat = new MeshPhysicalMaterial({ color: 0x0b0d12, roughness: 0.42, metalness: 0.0, clearcoat: 0.55, clearcoatRoughness: 0.35 });
    const stickerGeo = roundedSquare(0.8, 0.12);
    this.cubies = new Map();
    this.stickers = [];
    for (const p of PIECES) {
      const m = new Mesh(body, bodyMat);
      m.userData.piece = p;
      for (const f of p.faces) {
        const color = new Color(FACE_COLOR[f]);
        const mat = new MeshPhysicalMaterial({ color: color.clone(), roughness: 0.4, metalness: 0, clearcoat: 0.4, clearcoatRoughness: 0.3, emissive: new Color(0), emissiveIntensity: 1 });
        const s = new Mesh(stickerGeo, mat);
        const n = new Vector3(...FACE_NORMAL[f]);
        s.position.copy(n).multiplyScalar(0.4785);
        s.lookAt(n.clone().multiplyScalar(2));
        s.userData = { piece: p, face: f, base: color, target: color.clone(), glow: 0, glowTarget: 0 };
        m.add(s);
        this.stickers.push(s);
      }
      this.root.add(m);
      this.cubies.set(p.key, m);
    }
    // 地面柔影
    const shadow = new Mesh(new PlaneGeometry(6.4, 6.4), new MeshBasicMaterial({ map: shadowTexture(), transparent: true, depthWrite: false }));
    shadow.rotation.x = -Math.PI / 2;
    shadow.position.y = -2.35;
    this.scene.add(shadow);
    this.shadow = shadow;

    this.geo = new GeoCube();
    this.syncAll();

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.09;
    this.controls.enablePan = false;
    this.controls.enableZoom = false;
    this.controls.rotateSpeed = 0.85;
    this.controls.minPolarAngle = 8 * DEG;
    this.controls.maxPolarAngle = 172 * DEG;
    this.controls.addEventListener("start", () => { this.userOrbiting = true; this.camTween = null; onUserOrbit && onUserOrbit(); });
    this.controls.addEventListener("end", () => { this.userOrbiting = false; });
    this.spherical = new Spherical(9, CAM_PRESETS.home.phi * DEG, CAM_PRESETS.home.theta * DEG);
    this.distance = 9;
    this.applySpherical();

    this.anim = null;
    this.queue = Promise.resolve();
    this.camTween = null;
    this.focusTime = 0;
    this.running = true;
    this.lastT = performance.now();
    this.resize();
    this.ro = new ResizeObserver(() => this.resize());
    this.ro.observe(container);
    const loop = () => { this.frame(); this.raf = requestAnimationFrame(loop); };
    this.raf = requestAnimationFrame(loop);
    document.addEventListener("visibilitychange", () => { this.lastT = performance.now(); });
  }

  resize() {
    const w = this.container.clientWidth, h = this.container.clientHeight;
    if (!w || !h) return;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    // 让魔方（外接球半径约 2.7）在较短边方向上留出余量
    const vFov = this.camera.fov * DEG;
    const hFov = 2 * Math.atan(Math.tan(vFov / 2) * this.camera.aspect);
    const fit = Math.min(vFov, hFov);
    const narrow = w < 600, short = h < 300;
    this.distance = 2.85 / Math.sin(fit / 2) * (short ? 1.24 : narrow ? 1.14 : 1.06);
    // 窄屏与横屏手机这类矮画面把魔方略微上移，给底部的转动记号留出位置
    this.targetY = short ? -0.78 : narrow ? -0.62 : -0.18;
    this.camera.updateProjectionMatrix();
    if (this.controls) this.spherical.setFromVector3(this.camera.position.clone().sub(this.controls.target));
    this.applySpherical();
  }

  applySpherical() {
    this.spherical.radius = this.distance;
    const v = new Vector3().setFromSpherical(this.spherical);
    this.camera.position.copy(v);
    const ty = this.targetY ?? -0.18;
    this.camera.position.y += ty;
    this.camera.lookAt(0, ty, 0);
    if (this.controls) { this.controls.target.set(0, ty, 0); this.controls.update(); }
  }

  // 镜头预设（平滑过渡）
  look(presetName, ms = 750) {
    const p = CAM_PRESETS[presetName] || CAM_PRESETS.home;
    const cur = new Spherical().setFromVector3(this.camera.position.clone().sub(this.controls.target));
    let dTheta = p.theta * DEG - cur.theta;
    dTheta = Math.atan2(Math.sin(dTheta), Math.cos(dTheta));
    this.camTween = { t0: performance.now(), ms, from: { theta: cur.theta, phi: cur.phi }, to: { theta: cur.theta + dTheta, phi: p.phi * DEG } };
  }

  // 把几何模型的状态同步到网格
  syncCubie(c) {
    const mesh = this.cubies.get(c.piece.key);
    const r = c.rot;
    const m4 = new Matrix4().set(r[0][0], r[0][1], r[0][2], 0, r[1][0], r[1][1], r[1][2], 0, r[2][0], r[2][1], r[2][2], 0, 0, 0, 0, 1);
    mesh.quaternion.setFromRotationMatrix(m4);
    mesh.position.set(c.pos[0], c.pos[1], c.pos[2]);
  }
  syncAll() { for (const c of this.geo.cubies) this.syncCubie(c); }

  // 立即跳到“从还原状态依次施加 names”的状态
  setMoves(names) {
    this.finishAnim();
    this.geo.reset().applyAll(names);
    this.syncAll();
  }

  finishAnim() {
    if (!this.anim) return;
    const a = this.anim;
    this.anim = null;
    this.endAnim(a);
  }
  endAnim(a) {
    this.pivot.rotation.set(0, 0, 0);
    for (const mesh of a.meshes) this.root.attach(mesh);
    this.pivot.rotation.set(0, 0, 0);
    this.geo.apply(a.name);
    for (const c of this.geo.cubies) if (a.keys.has(c.piece.key)) this.syncCubie(c);
    a.resolve();
  }

  // 动画转一步；返回 Promise
  animate(name, ms = 320) {
    this.finishAnim();
    const spec = moveSpec(name);
    const keys = new Set();
    const meshes = [];
    for (const c of this.geo.cubies) {
      if (this.geo.inLayer(c, spec)) { keys.add(c.piece.key); meshes.push(this.cubies.get(c.piece.key)); }
    }
    this.pivot.rotation.set(0, 0, 0);
    this.pivot.updateMatrixWorld();
    for (const mesh of meshes) this.pivot.attach(mesh);
    const dur = Math.abs(spec.quarter) === 2 ? ms * 1.45 : ms;
    return new Promise((resolve) => {
      this.anim = { name, spec, keys, meshes, t0: performance.now(), ms: Math.max(dur, 1), resolve };
    });
  }

  // 着色：visible = 正常着色的块；focus = 当前小步要找/要放的块（发光）
  setStickering(visibleKeys, focusKeys) {
    for (const s of this.stickers) {
      const k = s.userData.piece.key;
      const show = !visibleKeys || visibleKeys.has(k);
      s.userData.target = show ? s.userData.base.clone() : GREY.clone();
      s.userData.glowTarget = focusKeys && focusKeys.has(k) ? 1 : 0;
    }
    this.focusTime = performance.now();
  }

  frame() {
    // 统一用 performance.now()：rAF 的时间戳可能早于构造时读取的时间，若出现负的 dt，颜色插值会外推失控
    const t = performance.now();
    const dt = Math.max(0, Math.min(64, t - this.lastT));
    this.lastT = t;
    if (this.anim) {
      const a = this.anim;
      const u = Math.min(1, (t - a.t0) / a.ms);
      const ang = ease(u) * a.spec.quarter * (Math.PI / 2);
      this.pivot.rotation.set(0, 0, 0);
      this.pivot.rotation[["x", "y", "z"][a.spec.axis]] = ang;
      if (u >= 1) { this.anim = null; this.endAnim(a); }
    }
    if (this.camTween && !this.userOrbiting) {
      const c = this.camTween;
      const u = Math.min(1, (t - c.t0) / c.ms);
      const e = ease(u);
      this.spherical.theta = MathUtils.lerp(c.from.theta, c.to.theta, e);
      this.spherical.phi = MathUtils.lerp(c.from.phi, c.to.phi, e);
      this.applySpherical();
      if (u >= 1) this.camTween = null;
    }
    // 颜色与发光渐变
    const k = Math.min(1, Math.max(0, 1 - Math.pow(0.0025, dt / 1000 * 2.2)));
    const pulse = 0.55 + 0.45 * Math.sin((t - this.focusTime) / 260);
    for (const s of this.stickers) {
      const d = s.userData;
      s.material.color.lerp(d.target, k);
      d.glow += (d.glowTarget - d.glow) * k;
      const g = d.glow * (0.16 + 0.2 * pulse);
      s.material.emissive.copy(d.base).multiplyScalar(g);
    }
    this.controls.update();
    this.renderer.render(this.scene, this.camera);
  }

  // —— 自由探索：在魔方上拖动来转层 ——
  enableDragTurns(onTurn) {
    const ray = new Raycaster();
    const ndc = new Vector2();
    const el = this.renderer.domElement;
    let start = null;
    // 贴纸和小块的黑边都可以拖（黑边约占每面三分之一，只认贴纸时按在黑边上会变成转视角）
    const targets = [...this.stickers, ...this.cubies.values()];
    const pick = (ev) => {
      const r = el.getBoundingClientRect();
      ndc.set(((ev.clientX - r.left) / r.width) * 2 - 1, -((ev.clientY - r.top) / r.height) * 2 + 1);
      ray.setFromCamera(ndc, this.camera);
      const hits = ray.intersectObjects(targets, false);
      return hits[0] || null;
    };
    this.dragHandlers = {
      down: (ev) => {
        if (!this.dragEnabled) return;
        const h = pick(ev);
        if (!h) return;
        // 命中魔方：接管这次拖动，不旋转视角
        this.controls.enabled = false;
        // 按命中点离中心最远的坐标轴判定是哪一面（黑边是圆角曲面，法线不可靠）
        const p = h.point;
        const a = [Math.abs(p.x), Math.abs(p.y), Math.abs(p.z)];
        const i = a.indexOf(Math.max(...a));
        const normal = new Vector3().setComponent(i, Math.sign(p.getComponent(i)));
        start = { x: ev.clientX, y: ev.clientY, point: h.point.clone(), normal, id: ev.pointerId };
        el.setPointerCapture(ev.pointerId);
      },
      move: (ev) => {
        if (!start || ev.pointerId !== start.id) return;
        const dx = ev.clientX - start.x, dy = ev.clientY - start.y;
        if (Math.hypot(dx, dy) < 14) return;
        const turn = this.dragToMove(start, dx, dy);
        start = null;
        this.controls.enabled = true;
        if (turn) onTurn(turn);
      },
      up: () => { start = null; this.controls.enabled = true; },
    };
    el.addEventListener("pointerdown", this.dragHandlers.down, true);
    el.addEventListener("pointermove", this.dragHandlers.move);
    el.addEventListener("pointerup", this.dragHandlers.up);
    el.addEventListener("pointercancel", this.dragHandlers.up);
  }

  // 由命中面法线与屏幕拖动方向推出要转的层
  dragToMove(start, dx, dy) {
    const n = start.normal; // 世界坐标中的面法线（轴向单位向量）
    const cam = this.camera;
    const p0 = start.point.clone().project(cam);
    // 在面内的两个候选方向
    const axes = [new Vector3(1, 0, 0), new Vector3(0, 1, 0), new Vector3(0, 0, 1)].filter((a) => Math.abs(a.dot(n)) < 0.5);
    let best = null;
    const drag = new Vector2(dx, -dy).normalize();
    for (const a of axes) {
      const p1 = start.point.clone().add(a.clone().multiplyScalar(0.5)).project(cam);
      const sdir = new Vector2(p1.x - p0.x, p1.y - p0.y);
      if (sdir.length() < 1e-6) continue;
      sdir.normalize();
      const dot = sdir.dot(drag);
      if (!best || Math.abs(dot) > Math.abs(best.dot)) best = { a, dot };
    }
    if (!best) return null;
    // 拖动方向 d（世界）= sign * a；转动轴 = n × d
    const d = best.a.clone().multiplyScalar(Math.sign(best.dot));
    const axis = new Vector3().crossVectors(n, d).round();
    const ai = Math.abs(axis.x) > 0.5 ? 0 : Math.abs(axis.y) > 0.5 ? 1 : 2;
    const sign = axis.getComponent(ai); // +1：绕正轴逆时针（右手）
    // 所在层：命中点在该轴上的坐标
    const local = start.point.clone().sub(start.normal.clone().multiplyScalar(0.45));
    const layer = Math.round(local.getComponent(ai));
    const fam = [["L", "M", "R"], ["D", "E", "U"], ["B", "S", "F"]][ai][layer + 1];
    // 该层“记号正方向”相对正轴的符号：R/U/F/S 为 -1（顺时针），L/D/B/M/E 为 +1
    const famSign = { R: -1, U: -1, F: -1, S: -1, L: 1, D: 1, B: 1, M: 1, E: 1 }[fam];
    const q = sign * famSign; // +1 → 记号顺时针
    if (fam === "M" || fam === "E" || fam === "S") return null; // 自由探索只开放六个面
    return q > 0 ? fam : fam + "'";
  }

  dispose() {
    cancelAnimationFrame(this.raf);
    this.ro.disconnect();
    this.renderer.dispose();
  }

  // 调试/测试：读取每块当前的整数位置与朝向（用于与 cubing.js 状态比对）
  debugGeo() { return this.geo; }
  // 测试：从实际网格读取世界坐标，换算成整数位置 + 贴纸朝向
  debugMeshState() {
    this.root.updateMatrixWorld(true);
    const out = {};
    for (const [k, mesh] of this.cubies) {
      const p = new Vector3(); const q = new Quaternion();
      mesh.getWorldPosition(p); mesh.getWorldQuaternion(q);
      const faces = {};
      for (const f of mesh.userData.piece.faces) {
        const n = new Vector3(...FACE_NORMAL[f]).applyQuaternion(q).round();
        faces[f] = [n.x, n.y, n.z];
      }
      out[k] = { pos: [Math.round(p.x), Math.round(p.y), Math.round(p.z)], faces };
    }
    return out;
  }
}
