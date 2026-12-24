// ============================================================
// main.js — Three.js 螺旋发光粒子圣诞树
// 纯发光点粒子 + 自定义 shader（位置插值在 GPU 完成，极致丝滑）
// ============================================================
import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { gesture, photos, bus, nextPhotoId, clamp, lerp, smoothstep } from "./store.js";

console.log("✅ main.js loaded (螺旋发光粒子版)");

let scene, camera, renderer, controls;

let booted = false;
let clock;
let elapsedTime = 0;   // 场景累计时间（只读一次 clock.getDelta()，避免每帧重复采样）
let treeRoot;
let treePoints, treeUniforms;
let ringGroup;
let heartGroup, heartLight, heartGlow;
let photoObjects = [];

const rand = (a, b) => a + Math.random() * (b - a);

/* ============================================================
   一、程序化贴图
   ============================================================ */
function radialTexture(inner = "rgba(255,255,255,0.95)", mid = "rgba(180,220,255,0.35)", outer = "rgba(120,180,255,0)") {
  const c = document.createElement("canvas");
  c.width = c.height = 128;
  const ctx = c.getContext("2d");
  const g = ctx.createRadialGradient(64, 64, 0, 64, 64, 64);
  g.addColorStop(0, inner);
  g.addColorStop(0.3, mid);
  g.addColorStop(1, outer);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 128, 128);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

/** 带相框 + 标题的照片贴图；图片异步加载完成后刷新 */
function frameTexture(image, caption) {
  const c = document.createElement("canvas");
  c.width = 512; c.height = 640;
  const ctx = c.getContext("2d");
  const drawFrame = (drawn) => {
    ctx.clearRect(0, 0, 512, 640);
    const g = ctx.createLinearGradient(0, 0, 512, 640);
    g.addColorStop(0, "#f6ead0"); g.addColorStop(0.5, "#d9bd8c"); g.addColorStop(1, "#9a7742");
    ctx.fillStyle = g; roundRect(ctx, 6, 6, 500, 628, 16); ctx.fill();
    ctx.strokeStyle = "rgba(70,44,16,0.5)"; ctx.lineWidth = 3; roundRect(ctx, 14, 14, 484, 612, 12); ctx.stroke();
    ctx.fillStyle = "#0b1610"; roundRect(ctx, 30, 30, 452, 500, 6); ctx.fill();
    if (drawn) {
      ctx.save(); roundRect(ctx, 30, 30, 452, 500, 6); ctx.clip();
      drawCover(ctx, drawn, 30, 30, 452, 500); ctx.restore();
    } else {
      ctx.fillStyle = "rgba(255,225,170,0.12)";
      ctx.font = '64px "Apple Color Emoji","Segoe UI Emoji",serif';
      ctx.textAlign = "center"; ctx.textBaseline = "middle";
      ctx.fillText("🎄", 256, 280);
    }
    ctx.fillStyle = "rgba(20,12,4,0.35)"; roundRect(ctx, 30, 546, 452, 62, 5); ctx.fill();
    ctx.fillStyle = "#fff3d4"; ctx.font = '500 27px "Songti SC","SimSun",serif';
    ctx.textAlign = "center"; ctx.textBaseline = "middle";
    let text = String(caption || "圣诞回忆");
    if (text.length > 12) text = text.slice(0, 11) + "…";
    ctx.fillText(text, 256, 578);
  };
  drawFrame(null);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  if (image) {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => { drawFrame(img); tex.needsUpdate = true; };
    img.onerror = () => {};
    img.src = image;
  }
  return tex;
}
function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath(); ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
}
function drawCover(ctx, img, x, y, w, h) {
  const ir = img.width / img.height, br = w / h;
  let sw, sh, sx, sy;
  if (ir > br) { sh = img.height; sw = sh * br; sx = (img.width - sw) / 2; sy = 0; }
  else { sw = img.width; sh = sw / br; sx = 0; sy = (img.height - sh) / 2; }
  ctx.drawImage(img, sx, sy, sw, sh, x, y, w, h);
}
/* ============================================================
   二、树的形态：螺旋丝带 + 层叠环
   ============================================================ */
const TREE_H = 9.6;
const TREE_BOTTOM = -4.8;
const TREE_R = 4.5;

function coneRadius(t) { return TREE_R * Math.pow(1 - t, 0.86); }
function treePoint(t, angle, jitter = 0) {
  const r = coneRadius(t) + jitter;
  return { x: Math.cos(angle) * r, y: TREE_BOTTOM + t * TREE_H, z: Math.sin(angle) * r };
}
function scatterPoint() {
  const u = Math.random(), v = Math.random();
  const theta = u * Math.PI * 2, phi = Math.acos(2 * v - 1);
  const r = rand(5.5, 12);
  return {
    x: Math.sin(phi) * Math.cos(theta) * r,
    y: Math.cos(phi) * r * 0.7 + rand(-1, 1),
    z: Math.sin(phi) * Math.sin(theta) * r,
  };
}

/** 生成螺旋 + 层叠混合的树形坐标 */
function spiralTreePoint(i) {
  const rnd = Math.random();
  const t = Math.pow(Math.random(), 0.72);          // 底部更密
  const baseR = coneRadius(t);
  let angle, r;
  if (rnd < 0.68) {
    // 螺旋丝带：6 条主螺旋
    const strands = 6, turns = 7.5;
    const strand = i % strands;
    angle = t * turns * Math.PI * 2 + strand * (Math.PI * 2 / strands) + rand(-0.14, 0.14);
    r = baseR * (0.9 + 0.22 * Math.random());
  } else if (rnd < 0.9) {
    // 层叠圆环：13 个离散高度，每层一圈
    const layers = 13;
    const layer = Math.floor(t * layers) / (layers - 1);
    const lt = clamp(layer);
    angle = Math.random() * Math.PI * 2;
    r = coneRadius(lt) * (0.94 + 0.1 * Math.random());
    return { x: Math.cos(angle) * r, y: TREE_BOTTOM + lt * TREE_H + rand(-0.08, 0.08), z: Math.sin(angle) * r, t: lt };
  } else {
    // 飘散粒子：填充锥形内部
    angle = Math.random() * Math.PI * 2;
    r = baseR * Math.sqrt(Math.random());
  }
  return { x: Math.cos(angle) * r, y: TREE_BOTTOM + t * TREE_H + rand(-0.06, 0.06), z: Math.sin(angle) * r, t };
}

/* ============================================================
   三、发光粒子系统（GPU 插值，丝滑）
   ============================================================ */
const PARTICLE_COUNT = 28000;

const VERT = `
  attribute vec3 aTree;
  attribute vec3 aScatter;
  attribute vec3 aText;
  attribute vec3 aWing;
  attribute vec4 aBflyMeta;   // xyz=蝴蝶中心, w=扇动相位
  attribute vec2 aEdgeWingT;  // x=文字描边权重, y=翅膀径向位置
  attribute float aTextT;
  attribute float aDelay;
  attribute vec2 aArcSwirl;   // x=飞行弧线高度, y=螺旋方向
  attribute float aSize;
  attribute float aPhase;
  attribute vec3 aColor;
  uniform float uSpread;
  uniform float uTime;
  uniform float uDpr;
  uniform float uFade;
  uniform float uMorph;
  uniform float uButterfly;
  uniform float uTextYaw;
  uniform float uTextScale;
  uniform float uTextFit;
  uniform float uTextCenterY;
  uniform float uPaletteWave;   // 换色光波进度 0→1
  varying vec3 vColor;
  varying float vAlpha;
  varying float vTextM;

  // 弧线飞行：以目标为圆心绕 Y 轴螺旋收拢，同时向上抛出一道拱弧
  vec3 flyTo(vec3 from, vec3 to, float prog, float arcAmt, float swirlAmt) {
    vec3 rel = from - to;
    float sw = sin(prog * 3.14159265);
    float ang = sw * swirlAmt * 1.6;
    float ca = cos(ang), sa = sin(ang);
    rel.xz = vec2(rel.x * ca + rel.z * sa, -rel.x * sa + rel.z * ca);
    rel.y += sw * arcAmt;
    return to + rel * (1.0 - prog);
  }

  void main() {
    vec3 basePos = mix(aTree, aScatter, uSpread);
    // 散开时的漂浮扰动
    float w = uSpread * 0.5;
    basePos.x += sin(uTime * 0.7 + aPhase) * w;
    basePos.y += cos(uTime * 0.55 + aPhase) * w;
    basePos.z += sin(uTime * 0.65 + aPhase * 1.4) * w;

    float cy = cos(uTextYaw), sy = sin(uTextYaw);

    // —— 蝴蝶形态：翅膀快扇慢收 + 轻微俯仰、侧倾与漂浮 ——
    float beat = 0.5 + 0.5 * sin(uTime * 6.2 + aBflyMeta.w);
    beat = beat * beat * (3.0 - 2.0 * beat);           // 扇动缓入缓出，更像真蝴蝶
    float flap = 0.10 + 1.05 * beat;
    float tilt = 0.28 * sin(uTime * 1.25 + aBflyMeta.w * 1.7);
    vec3 wp = aWing;
    wp.z += abs(wp.x) * sin(flap);   // 两侧翅膀同时向镜头方向收拢
    wp.x = wp.x * cos(flap);
    float ct = cos(tilt), stl = sin(tilt);
    vec3 bp = vec3(wp.x * ct + wp.z * stl, wp.y, -wp.x * stl + wp.z * ct);
    bp.y += wp.x * 0.10 * sin(uTime * 1.1 + aBflyMeta.w);  // 轻微侧倾，像在滑翔
    vec3 bc = aBflyMeta.xyz;
    bc.x += sin(uTime * 0.75 + aBflyMeta.w) * 0.28;
    bc.y += sin(uTime * 1.45 + aBflyMeta.w * 1.3) * 0.18 - (beat - 0.5) * 0.07;
    bc.z += sin(uTime * 0.6 + aBflyMeta.w * 1.5) * 0.16;
    vec3 bpos = (bc + bp) * (uTextScale * uTextFit);
    bpos.y += uTextCenterY * (1.0 - uTextFit) * uTextScale;
    bpos = vec3(bpos.x * cy + bpos.z * sy, bpos.y, -bpos.x * sy + bpos.z * cy);

    // —— 文字形态：aDelay 让文字从左到右逐字成形 ——
    float rawT = clamp((uMorph - aDelay * 0.55) / 0.45, 0.0, 1.0);
    float m = rawT * rawT * (3.0 - 2.0 * rawT);
    vec3 tpos = aText * (uTextScale * uTextFit);
    tpos = vec3(tpos.x * cy + tpos.z * sy, tpos.y, -tpos.x * sy + tpos.z * cy);
    tpos *= 1.0 + sin(uTime * 1.15) * 0.014 * m;
    tpos.x += sin(uTime * 1.3 + aPhase) * 0.03 * m;
    tpos.y += cos(uTime * 1.0 + aTextT * 5.0 + aPhase * 1.3) * 0.035 * m;
    tpos.y += uTextCenterY * (1.0 - uTextFit) * uTextScale;

    // 两段式变形：树 → 蝴蝶（逐粒子错峰汇聚）→ 文字（逐字错峰成形）
    float rawB = clamp((uButterfly - aDelay * 0.30) / 0.70, 0.0, 1.0);
    float bm = rawB * rawB * (3.0 - 2.0 * rawB);
    vec3 posB = flyTo(basePos, bpos, bm, aArcSwirl.x * 0.75, aArcSwirl.y * 0.7);
    vec3 pos = flyTo(posB, tpos, m, aArcSwirl.x, aArcSwirl.y);

    // 配色：树色 → 蝴蝶翅膀（粉紫渐变 + 冰蓝翼缘，随扇动闪烁）→ 文字渐变
    float sweep = 0.5 + 0.5 * sin(uTime * 1.35 - aTextT * 9.0);
    // 虹彩渐变：冰蓝 → 紫罗兰 → 玫粉 → 香槟金，带逐粒子细微色差；压低底色避免叠白，高光集中在描边
    float gt = clamp(aTextT + 0.045 * sin(aPhase * 2.3), 0.0, 1.0);
    vec3 gradCol = mix(vec3(0.30, 0.66, 1.00), vec3(0.62, 0.36, 1.00), smoothstep(0.00, 0.38, gt));
    gradCol = mix(gradCol, vec3(1.00, 0.30, 0.66), smoothstep(0.26, 0.66, gt));
    gradCol = mix(gradCol, vec3(1.00, 0.80, 0.42), smoothstep(0.58, 1.00, gt));
    float edgeW = aEdgeWingT.x;
    // 文字粒子在笔画内高度重叠（加色混合会叠加几十次），单粒子亮度必须压得很低，叠加后才是饱满的渐变彩光
    vec3 textCol = gradCol * (0.048 + 0.020 * sweep + edgeW * 0.085);
    textCol += mix(gradCol, vec3(1.0, 0.88, 0.76), 0.30) * edgeW * sweep * 0.080;   // 描边上的流动亮边
    // 蝴蝶翅膀：紫罗兰翅根 → 玫粉翅面 → 冰蓝翼缘，叠加翅脉/环斑与一点金色闪粉
    float wingT = aEdgeWingT.y;
    vec3 bcol = mix(vec3(0.58, 0.28, 1.0), vec3(1.0, 0.30, 0.78), smoothstep(0.06, 0.55, wingT));
    bcol = mix(bcol, vec3(0.34, 0.80, 1.0), smoothstep(0.72, 1.0, wingT) * 0.85);
    float wingAng = atan(aWing.y, abs(aWing.x) + 0.03);
    float veins = 0.5 + 0.5 * sin(wingAng * 13.0 + aBflyMeta.w);
    float rings = 0.5 + 0.5 * sin(wingT * 19.0 - aBflyMeta.w * 2.0);
    float pattern = 0.74 + 0.26 * max(veins * 0.55, rings * 0.62);
    float shimmer = 0.74 + 0.34 * sin(uTime * 5.2 + aPhase * 1.7 + wingT * 7.0);
    bcol *= pattern * shimmer * 0.56;   // 压低叠加亮度，避免成团后发白、保住颜色
    bcol += vec3(1.0, 0.82, 0.50) * smoothstep(0.88, 1.0, wingT) * (0.25 + 0.5 * veins) * 0.85;
    vColor = mix(mix(aColor, bcol, bm), textCol, m);
    // 换配色瞬间：一道亮波自下而上扫过树身 + 整体微微提亮，让颜色切换一眼可见（文字/蝴蝶形态不受影响）
    float waveK = clamp(uPaletteWave, 0.0, 1.0);
    float wavePulse = sin(waveK * 3.14159265) * (1.0 - m) * (1.0 - bm);
    float wavePos = fract((aTree.y + 4.8) / 9.6 - waveK * 1.05);
    float waveBand = smoothstep(0.14, 0.0, wavePos);
    vColor *= 1.0 + 0.28 * wavePulse;
    vColor += vec3(1.0, 0.88, 0.64) * waveBand * wavePulse * 0.85;

    // 闪烁 × 整体淡出（旧文案展示时粒子隐去）
    vAlpha = (0.55 + 0.45 * sin(uTime * 2.2 + aPhase * 2.0)) * uFade;
    vAlpha *= mix(1.0, 0.85 + 0.15 * aEdgeWingT.x, m);
    vTextM = m;
    vec4 mv = modelViewMatrix * vec4(pos, 1.0);
    float bflySize = 0.95 + wingT * 0.35;
    gl_PointSize = aSize * uDpr * (72.0 / max(-mv.z, 0.1))
      * (1.0 - 0.25 * uSpread * (1.0 - m))
      * mix(mix(1.0, bflySize, bm), 1.05 + aEdgeWingT.x * 0.55, m);
    gl_Position = projectionMatrix * mv;
  }
`;
const FRAG = `
  precision mediump float;
  varying vec3 vColor;
  varying float vAlpha;
  varying float vTextM;
  void main() {
    vec2 uv = gl_PointCoord - 0.5;
    float d = length(uv);
    if (d > 0.5) discard;
    // 双层辉光：紧致亮核 + 柔和外晕，让粒子像真正的发光星点而非硬白点
    float core = smoothstep(0.17, 0.0, d);              // 中心亮点
    float halo = pow(smoothstep(0.5, 0.0, d), 1.35);    // 外围柔光
    float glow = core * 0.85 + halo * 0.6;
    // 亮核处微微提亮并偏白，边缘保留本色，层次更通透；文字成形后粒子高度重叠，不再加白以保住彩色渐变
    vec3 lit = mix(vColor, vec3(1.0), core * 0.35 * (1.0 - vTextM));
    gl_FragColor = vec4(lit, glow * clamp(vAlpha, 0.0, 1.0));
  }
`;

// —— 配色主题：比 V（✌️）手势循环切换 ——
// 每套包含树身五段渐变（底→顶）+ 两组点缀粒子颜色（原蓝/紫粒子的位置）+ 底部光环颜色
// 参考配色：经典粉、冰蓝 ICE、翡翠圣诞绿、极光、红金、冰白
const PALETTES = [
  {
    id: "blush", label: "经典粉 BLUSH", bg: 0x12060f,
    deep: 0xc2187a, cold: 0xff5ca8, white: 0xffc4de, warm: 0xff8ec5, gold: 0xffe6ee,
    accentBlue: [0x6fc8ff, 0x4f8dff, 0x93b8ff],          // 蓝紫点缀
    accentPurple: [0x9b5cff, 0x7c4dff, 0xb678ff],
    ring: [0xff8ec5, 0xffd0e4, 0xff6fb5, 0xffc0dc],
  },
  {
    id: "ice", label: "冰蓝 ICE", bg: 0x04102a,
    deep: 0x0a3f96, cold: 0x2a9cff, white: 0x9fe0ff, warm: 0x4f8cff, gold: 0xe0f7ff,
    accentBlue: [0xffffff, 0xdff5ff, 0x9fe0ff],          // 冰白闪粉
    accentPurple: [0xffd27a, 0xffe9b0, 0x5fc0ff],        // 暖金 / 冰蓝灯珠
    ring: [0x6fd0ff, 0xd6f4ff, 0x4fa8ff, 0xbfe9ff],
  },
  {
    id: "emerald", label: "翡翠圣诞绿 EMERALD", bg: 0x03140b,
    deep: 0x033d1a, cold: 0x0fa84a, white: 0x8aeb96, warm: 0x22b957, gold: 0xe2ffd0,
    accentBlue: [0xff3b30, 0xe6293a, 0xff5a4d],          // 红灯泡
    accentPurple: [0xffd23f, 0xffe066, 0xffb703],        // 金灯泡
    ring: [0x2fd06a, 0xa8ffd0, 0xffd23f, 0xff5c5c],
  },
  {
    id: "aurora", label: "极光 AURORA", bg: 0x060b1e,
    deep: 0x074d6b, cold: 0x12cfb8, white: 0x8df5e0, warm: 0x2ee0b0, gold: 0xe0fff8,
    accentBlue: [0x8b5cff, 0x6a4dff, 0x4f8dff],          // 紫罗兰 / 宝蓝
    accentPurple: [0xff4dd2, 0xd05cff, 0xff6fb5],        // 玫粉 / 紫红
    ring: [0x3fe6d6, 0x9ff8ff, 0x9b6bff, 0xff6fd9],
  },
  {
    id: "ruby", label: "红金 RUBY", bg: 0x1a0508,
    deep: 0x6e0812, cold: 0xc4182a, white: 0xff5240, warm: 0xd11c26, gold: 0xffa86a,
    accentBlue: [0xffd23f, 0xffe066, 0xffb703],          // 金灯泡
    accentPurple: [0xfff3d0, 0xffe8b8, 0xffd98a],        // 暖白 / 香槟金
    ring: [0xff5a4d, 0xffd36b, 0xff8a6b, 0xffe9b8],
  },
  {
    id: "white", label: "冰白 ICE WHITE", bg: 0x0a1622,
    deep: 0x4f95cc, cold: 0xbfe6ff, white: 0xffffff, warm: 0xf0faff, gold: 0xffffff,
    accentBlue: [0xffffff, 0xf5fcff, 0xe0f5ff],          // 纯白闪粉
    accentPurple: [0xffe2a0, 0xfff0cc, 0xffd27a],        // 少量暖金点缀
    ring: [0xbfe4ff, 0xffffff, 0x8fc8ff, 0xe6f6ff],
  },
];
let paletteIndex = 0;
const TREE_DEEP = new THREE.Color();
const TREE_COLD = new THREE.Color();
const TREE_WHITE = new THREE.Color();
const TREE_WARM = new THREE.Color();
const TREE_GOLD = new THREE.Color();
const _treeColor = new THREE.Color();
let ACCENT_COLORS = { blue: [], purple: [] };
let treeColorsAttr = null, treeT = null, accentKind = null;
let ringMats = [];

function treeColor(t) {
  const c = _treeColor;
  if (t < 0.28) c.copy(TREE_DEEP).lerp(TREE_COLD, smoothstep(0, 0.28, t));
  else if (t < 0.55) c.copy(TREE_COLD).lerp(TREE_WHITE, smoothstep(0.28, 0.55, t));
  else if (t < 0.82) c.copy(TREE_WHITE).lerp(TREE_WARM, smoothstep(0.55, 0.82, t));
  else c.copy(TREE_WARM).lerp(TREE_GOLD, smoothstep(0.82, 1, t));
  c.offsetHSL(rand(-0.012, 0.012), rand(-0.035, 0.035), rand(-0.05, 0.07));
  return c;
}

// 少量点缀粒子嵌在树身里（冷暖对比，让树更有层次）；不同主题下换色但位置不变
const BLUE_PARTICLE_CHANCE = 0.062;
const PURPLE_PARTICLE_CHANCE = 0.2;
const _accentColor = new THREE.Color();
function accentTreeColor(kind) {
  const list = ACCENT_COLORS[kind];
  const c = _accentColor.copy(list[Math.floor(Math.random() * list.length)]);
  c.offsetHSL(rand(-0.015, 0.015), rand(-0.05, 0.05), rand(-0.04, 0.08));
  return c;
}

let paletteWaveCur = 1;          // 换色光波进度：0→1 期间一道亮波自下而上扫过树身
let paletteFrom = null, paletteTo = null, paletteBlend = 1;
const PALETTE_BLEND_S = 0.45;    // 旧配色 → 新配色的平滑过渡时长（秒）

/** 应用配色主题：更新渐变预设、点缀色、底部光环与背景色，并平滑过渡全部粒子颜色 */
function applyPalette(index, silent = false) {
  paletteIndex = ((index % PALETTES.length) + PALETTES.length) % PALETTES.length;
  const p = PALETTES[paletteIndex];
  TREE_DEEP.setHex(p.deep); TREE_COLD.setHex(p.cold); TREE_WHITE.setHex(p.white);
  TREE_WARM.setHex(p.warm); TREE_GOLD.setHex(p.gold);
  ACCENT_COLORS = {
    blue: p.accentBlue.map(h => new THREE.Color(h)),
    purple: p.accentPurple.map(h => new THREE.Color(h)),
  };
  for (let i = 0; i < ringMats.length; i++) ringMats[i].color.setHex(p.ring[i % p.ring.length]);
  if (scene && scene.background) scene.background.setHex(p.bg);   // 背景夜色也换成与主题呼应的色调
  if (treeColorsAttr && treeT && accentKind) {
    const target = new Float32Array(PARTICLE_COUNT * 3);
    for (let i = 0; i < PARTICLE_COUNT; i++) {
      const kind = accentKind[i];
      const c = kind === 1 ? accentTreeColor("blue")
        : kind === 2 ? accentTreeColor("purple") : treeColor(treeT[i]);
      target[i * 3] = c.r; target[i * 3 + 1] = c.g; target[i * 3 + 2] = c.b;
    }
    if (silent) {
      treeColorsAttr.array.set(target);
      treeColorsAttr.needsUpdate = true;
    } else {
      paletteFrom = treeColorsAttr.array.slice();
      paletteTo = target;
      paletteBlend = 0;
      paletteWaveCur = 0;          // 触发一道自下而上的亮波，让换色更醒目
    }
  }
  gesture.paletteName = p.label;
  if (!silent) {
    const color = `#${p.cold.toString(16).padStart(6, "0")}`;
    bus.emit("ui:palette", { label: p.label, color });
  }
}
applyPalette(0, true);

/** OK 手势拼出的文字 */
const NAME_TEXT = "赵子言圣诞快乐";
const NAME_FONT_FAMILY = '"STKaiti","KaiTi","Kaiti SC","Songti SC","SimSun","Microsoft YaHei",serif';
const NAME_LAYOUT_W = 2400, NAME_LAYOUT_H = 480;

/** 在画布上排版整句文字：自适应字号铺满画布宽度，返回每个字的横向区间 */
function layoutNameText(ctx, W, H) {
  const chars = [...NAME_TEXT];
  const maxTextW = W - 120;
  let fontSize = 300, spacing = 0, widths = [], total = 0;
  for (let pass = 0; pass < 6; pass++) {
    ctx.font = `900 ${Math.floor(fontSize)}px ${NAME_FONT_FAMILY}`;
    widths = chars.map(ch => ctx.measureText(ch).width);
    spacing = fontSize * 0.12;
    total = widths.reduce((a, b) => a + b, 0) + spacing * (chars.length - 1);
    if (total <= maxTextW) break;
    fontSize *= (maxTextW / total) * 0.97;
  }
  const startX = (W - total) / 2;
  const bounds = [];
  let x = startX;
  for (let i = 0; i < chars.length; i++) {
    bounds.push([x, x + widths[i]]);
    x += widths[i] + spacing;
  }
  return { chars, fontSize, spacing, widths, total, startX, bounds, baseY: H / 2 + fontSize * 0.02 };
}

function drawNameText(ctx, layout) {
  ctx.textAlign = "center"; ctx.textBaseline = "middle";
  layout.chars.forEach((ch, i) => {
    ctx.fillText(ch, (layout.bounds[i][0] + layout.bounds[i][1]) / 2, layout.baseY);
  });
}

/** 把文字栅格化成粒子目标点：笔画描边 + 内部填充分开采样，并带上逐字延迟、渐变坐标等属性 */
function buildNamePositions() {
  const W = NAME_LAYOUT_W, H = NAME_LAYOUT_H;
  const c = document.createElement("canvas");
  c.width = W; c.height = H;
  const ctx = c.getContext("2d", { willReadFrequently: true });
  ctx.fillStyle = "#000"; ctx.fillRect(0, 0, W, H);
  const layout = layoutNameText(ctx, W, H);
  ctx.fillStyle = "#fff";
  drawNameText(ctx, layout);

  const data = ctx.getImageData(0, 0, W, H).data;
  const step = 2;
  const gw = Math.floor(W / step), gh = Math.floor(H / step);
  const mask = new Uint8Array(gw * gh);
  for (let gy = 0; gy < gh; gy++) {
    for (let gx = 0; gx < gw; gx++) {
      if (data[((gy * step) * W + gx * step) * 4] > 128) mask[gy * gw + gx] = 1;
    }
  }
  const charAt = (px) => {
    for (let i = 0; i < layout.bounds.length; i++) {
      if (px >= layout.bounds[i][0] - layout.spacing * 0.5 && px <= layout.bounds[i][1] + layout.spacing * 0.5) return i;
    }
    return layout.bounds.length - 1;
  };
  // 描边点（上下左右任一邻格为空）与内部填充点分开收集
  const edgePts = [], fillPts = [];
  let minX = W, maxX = 0, minY = H, maxY = 0;
  for (let gy = 1; gy < gh - 1; gy++) {
    for (let gx = 1; gx < gw - 1; gx++) {
      const idx = gy * gw + gx;
      if (!mask[idx]) continue;
      const px = gx * step, py = gy * step;
      if (px < minX) minX = px;
      if (px > maxX) maxX = px;
      if (py < minY) minY = py;
      if (py > maxY) maxY = py;
      const ci = charAt(px);
      const isEdge = !mask[idx - 1] || !mask[idx + 1] || !mask[idx - gw] || !mask[idx + gw];
      (isEdge ? edgePts : fillPts).push(px, py, ci);
    }
  }

  // 设计基准尺寸（宽屏）：实际每帧再按当前屏幕宽高比缩放适配（uTextFit），窗口变化也不裁切
  const maxW = 16.8, maxH = 3.6;
  const centerY = 0.4;

  const positions = new Float32Array(PARTICLE_COUNT * 3);
  const textT = new Float32Array(PARTICLE_COUNT);
  const edge = new Float32Array(PARTICLE_COUNT);
  const delay = new Float32Array(PARTICLE_COUNT);
  const edgeCount = edgePts.length / 3, fillCount = fillPts.length / 3;
  if (!edgeCount && !fillCount) {
    // 极端兜底：字体缺失导致没有像素时，撒一个横向矩形
    for (let i = 0; i < PARTICLE_COUNT; i++) {
      const x = rand(-maxW / 2, maxW / 2);
      positions[i * 3] = x;
      positions[i * 3 + 1] = centerY + rand(-1, 1);
      positions[i * 3 + 2] = rand(-0.15, 0.15);
      textT[i] = clamp(x / maxW + 0.5);
      edge[i] = 0;
      delay[i] = Math.random() * 0.7;
    }
    return { positions, textT, edge, delay, worldW: maxW, worldH: 2, centerY, bbox: { minX: 0, maxX: W, minY: 0, maxY: H } };
  }

  const aspect = (maxX - minX + 1) / (maxY - minY + 1);
  let worldW = maxW, worldH = worldW / aspect;
  if (worldH > maxH) { worldH = maxH; worldW = worldH * aspect; }
  const sx = worldW / (maxX - minX + 1), sy = worldH / (maxY - minY + 1);
  const cx = (minX + maxX) / 2, cy = (minY + maxY) / 2;
  const lastChar = Math.max(1, layout.bounds.length - 1);
  for (let i = 0; i < PARTICLE_COUNT; i++) {
    // 约 42% 粒子落在笔画描边上，让文字轮廓更锐利、更有霓虹感
    const useEdge = edgeCount > 0 && (fillCount === 0 || Math.random() < 0.42);
    const arr = useEdge ? edgePts : fillPts;
    const j = Math.floor(Math.random() * (arr.length / 3)) * 3;
    const px = arr[j], py = arr[j + 1], ci = arr[j + 2];
    positions[i * 3] = (px + rand(-1.1, 1.1) - cx) * sx;
    positions[i * 3 + 1] = -(py + rand(-1.1, 1.1) - cy) * sy + centerY;
    positions[i * 3 + 2] = rand(-0.18, 0.18);
    textT[i] = clamp((px - minX) / Math.max(1, maxX - minX));
    edge[i] = useEdge ? 1 : 0;
    // 从左到右逐字成形：字序号决定基础延迟，再加一点随机错峰
    delay[i] = (ci / lastChar) * 0.55 + Math.random() * 0.22;
  }
  return { positions, textT, edge, delay, worldW, worldH, centerY, bbox: { minX, maxX, minY, maxY } };
}

/** 文字背后的柔和光晕（模糊文本贴图），只在 OK 成形时淡入 */
let nameHalo = null, nameHaloMat = null, nameBaseW = 16.8;
function buildNameHalo(meta) {
  const W = NAME_LAYOUT_W, H = NAME_LAYOUT_H;
  const c = document.createElement("canvas");
  c.width = W; c.height = H;
  const ctx = c.getContext("2d");
  const layout = layoutNameText(ctx, W, H);
  // 两层模糊：近处柔紫光晕 + 远处暖金光雾（与文字渐变色呼应）
  ctx.save();
  ctx.filter = "blur(14px)";
  ctx.fillStyle = "rgba(205,150,255,0.92)";
  drawNameText(ctx, layout);
  ctx.restore();
  ctx.save();
  ctx.filter = "blur(42px)";
  ctx.fillStyle = "rgba(255,185,150,0.85)";
  drawNameText(ctx, layout);
  ctx.restore();

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  const mat = new THREE.MeshBasicMaterial({
    map: tex, transparent: true, opacity: 0, blending: THREE.AdditiveBlending,
    depthWrite: false, toneMapped: false,
  });
  const { minX, maxX, minY, maxY } = meta.bbox;
  const plane = new THREE.Mesh(
    new THREE.PlaneGeometry(meta.worldW * (W / (maxX - minX + 1)), meta.worldH * (H / (maxY - minY + 1))),
    mat
  );
  plane.position.set(0, meta.centerY, -0.6);
  plane.visible = false;
  scene.add(plane);
  nameHalo = plane;
  nameHaloMat = mat;
}

/** OK 手势中间形态：12 只蝴蝶的编队（坐标在文字平面内，centerY=0.4，与文字共用镜头补偿） */
const BFLY_FLOCK = [
  { x: -6.6, y: 0.75, z: 0.25, s: 2.75, phase: 0.0 },
  { x: -4.9, y: -0.65, z: -0.35, s: 2.40, phase: 1.3 },
  { x: -3.2, y: 0.85, z: 0.35, s: 2.65, phase: 2.4 },
  { x: -1.5, y: -0.35, z: -0.25, s: 2.45, phase: 3.3 },
  { x: 0.2, y: 0.95, z: 0.30, s: 2.75, phase: 4.2 },
  { x: 1.9, y: -0.40, z: -0.30, s: 2.45, phase: 5.1 },
  { x: 3.6, y: 0.85, z: 0.25, s: 2.65, phase: 0.8 },
  { x: 5.3, y: -0.55, z: -0.35, s: 2.40, phase: 1.9 },
  { x: 6.8, y: 0.80, z: 0.15, s: 2.60, phase: 2.9 },
  { x: -2.4, y: 2.15, z: 0.10, s: 2.10, phase: 3.8 },
  { x: 0.9, y: 2.25, z: 0.20, s: 2.20, phase: 4.9 },
  { x: 4.3, y: 2.10, z: 0.05, s: 2.05, phase: 5.7 },
];

/** 在画布上画一只蝴蝶剪影并采样成归一化点集（x∈[-0.5,0.5] 为全翼展，身体在 x=0） */
function buildButterflyLayout() {
  const S = 256;
  const c = document.createElement("canvas");
  c.width = c.height = S;
  const ctx = c.getContext("2d", { willReadFrequently: true });
  ctx.fillStyle = "#000"; ctx.fillRect(0, 0, S, S);
  ctx.save();
  ctx.translate(S / 2, S / 2);
  ctx.fillStyle = "#fff";
  ctx.strokeStyle = "#fff";
  ctx.lineCap = "round";
  const drawWings = () => {
    // 上翼
    ctx.beginPath();
    ctx.moveTo(4, -8);
    ctx.bezierCurveTo(16, -72, 84, -100, 112, -58);
    ctx.bezierCurveTo(128, -28, 96, 0, 10, 4);
    ctx.closePath(); ctx.fill();
    // 下翼
    ctx.beginPath();
    ctx.moveTo(8, 2);
    ctx.bezierCurveTo(58, 2, 98, 20, 96, 58);
    ctx.bezierCurveTo(92, 94, 46, 90, 12, 32);
    ctx.closePath(); ctx.fill();
  };
  drawWings();
  ctx.save(); ctx.scale(-1, 1); drawWings(); ctx.restore();
  // 身体
  ctx.beginPath(); ctx.ellipse(0, 6, 7, 58, 0, 0, Math.PI * 2); ctx.fill();
  // 触角
  ctx.lineWidth = 4;
  ctx.beginPath(); ctx.moveTo(-3, -46); ctx.quadraticCurveTo(-16, -82, -34, -96); ctx.stroke();
  ctx.beginPath(); ctx.moveTo(3, -46); ctx.quadraticCurveTo(16, -82, 34, -96); ctx.stroke();
  ctx.restore();

  const data = ctx.getImageData(0, 0, S, S).data;
  const pts = [];
  const step = 2;
  for (let py = 0; py < S; py += step) {
    for (let px = 0; px < S; px += step) {
      if (data[(py * S + px) * 4] > 128) pts.push(px, py);
    }
  }
  const count = pts.length / 2;
  for (let i = 0; i < pts.length; i += 2) {
    pts[i] = (pts[i] - S / 2) / S;
    pts[i + 1] = -(pts[i + 1] - S / 2) / S;   // 屏幕 y 向下 → 世界 y 向上
  }
  return { pts, count };
}

/** 树体粒子 + OK 手势蝴蝶/文字形态 */
function buildTreeParticles() {
  const geo = new THREE.BufferGeometry();
  const tree = new Float32Array(PARTICLE_COUNT * 3);
  const scatter = new Float32Array(PARTICLE_COUNT * 3);
  const colors = new Float32Array(PARTICLE_COUNT * 3);
  const sizes = new Float32Array(PARTICLE_COUNT);
  const phases = new Float32Array(PARTICLE_COUNT);
  treeT = new Float32Array(PARTICLE_COUNT);
  accentKind = new Uint8Array(PARTICLE_COUNT);

  for (let i = 0; i < PARTICLE_COUNT; i++) {
    const tp = spiralTreePoint(i);
    const sc = scatterPoint();
    tree[i * 3] = tp.x; tree[i * 3 + 1] = tp.y; tree[i * 3 + 2] = tp.z;
    treeT[i] = tp.t;                      // 记下高度序号，换配色时据此重算同款渐变
    scatter[i * 3] = sc.x; scatter[i * 3 + 1] = sc.y; scatter[i * 3 + 2] = sc.z;
    const roll = Math.random();
    const accent = roll < BLUE_PARTICLE_CHANCE ? "blue"
      : roll < BLUE_PARTICLE_CHANCE + PURPLE_PARTICLE_CHANCE ? "purple" : null;
    accentKind[i] = accent === "blue" ? 1 : accent === "purple" ? 2 : 0;
    const c = accent ? accentTreeColor(accent) : treeColor(tp.t);
    colors[i * 3] = c.r; colors[i * 3 + 1] = c.g; colors[i * 3 + 2] = c.b;
    // 大小分层：多数细密星点 + 少量较大亮点；蓝/紫粒子略大一些，像嵌在树里的宝石
    sizes[i] = accent === "purple"
      ? (Math.random() < 0.6 ? rand(1.6, 2.8) : rand(0.9, 1.7))
      : accent === "blue"
        ? (Math.random() < 0.55 ? rand(1.4, 2.5) : rand(0.8, 1.6))
        : (Math.random() < 0.08 ? rand(2.2, 3.4) : rand(0.7, 1.7));
    phases[i] = rand(0, Math.PI * 2);
  }
  const name = buildNamePositions();
  const arcSwirl = new Float32Array(PARTICLE_COUNT * 2);
  const edgeWingT = new Float32Array(PARTICLE_COUNT * 2);
  const bflyMeta = new Float32Array(PARTICLE_COUNT * 4);
  // 蝴蝶中间形态：粒子按 i % 8 分给 8 只蝴蝶，每只采样的翅膀点形状一致
  const bflyShape = buildButterflyLayout();
  const NB = BFLY_FLOCK.length;
  const wingPos = new Float32Array(PARTICLE_COUNT * 3);
  for (let i = 0; i < PARTICLE_COUNT; i++) {
    arcSwirl[i * 2] = rand(-0.25, 1.5);        // 飞行弧线：多数向上抛起，少量向下绕行
    arcSwirl[i * 2 + 1] = rand(-1.15, 1.15);   // 螺旋方向与圈数（正负决定顺/逆时针）
    edgeWingT[i * 2] = name.edge[i];
    const f = BFLY_FLOCK[i % NB];
    const j = Math.floor(Math.random() * bflyShape.count) * 2;
    const lx = (bflyShape.pts[j] + rand(-0.006, 0.006)) * f.s;
    const ly = (bflyShape.pts[j + 1] + rand(-0.006, 0.006)) * f.s;
    wingPos[i * 3] = lx;
    wingPos[i * 3 + 1] = ly;
    wingPos[i * 3 + 2] = rand(-0.03, 0.03);
    bflyMeta[i * 4] = f.x;
    bflyMeta[i * 4 + 1] = f.y + 0.4;           // 与文字同一平面基准 centerY
    bflyMeta[i * 4 + 2] = f.z;
    bflyMeta[i * 4 + 3] = f.phase;             // 同一只蝴蝶的粒子相位一致，翅膀同步扇动
    edgeWingT[i * 2 + 1] = clamp(Math.hypot(lx, ly) / (0.5 * f.s), 0, 1);
  }

  geo.setAttribute("position", new THREE.BufferAttribute(tree, 3)); // 占位，实际用 aTree
  geo.setAttribute("aTree", new THREE.BufferAttribute(tree, 3));
  geo.setAttribute("aScatter", new THREE.BufferAttribute(scatter, 3));
  geo.setAttribute("aText", new THREE.BufferAttribute(name.positions, 3));
  geo.setAttribute("aWing", new THREE.BufferAttribute(wingPos, 3));
  geo.setAttribute("aBflyMeta", new THREE.BufferAttribute(bflyMeta, 4));
  geo.setAttribute("aEdgeWingT", new THREE.BufferAttribute(edgeWingT, 2));
  geo.setAttribute("aTextT", new THREE.BufferAttribute(name.textT, 1));
  geo.setAttribute("aDelay", new THREE.BufferAttribute(name.delay, 1));
  geo.setAttribute("aArcSwirl", new THREE.BufferAttribute(arcSwirl, 2));
  treeColorsAttr = new THREE.BufferAttribute(colors, 3);
  geo.setAttribute("aColor", treeColorsAttr);
  geo.setAttribute("aSize", new THREE.BufferAttribute(sizes, 1));
  geo.setAttribute("aPhase", new THREE.BufferAttribute(phases, 1));

  treeUniforms = {
    uSpread: { value: 0 },
    uTime: { value: 0 },
    uDpr: { value: displayDpr() },
    uFade: { value: 1 },
    uMorph: { value: 0 },
    uButterfly: { value: 0 },
    uTextYaw: { value: 0 },
    uTextScale: { value: 1 },
    uTextFit: { value: 1 },
    uTextCenterY: { value: name.centerY },
    uPaletteWave: { value: 1 },
  };
  nameBaseW = name.worldW;
  const mat = new THREE.ShaderMaterial({
    uniforms: treeUniforms,
    vertexShader: VERT,
    fragmentShader: FRAG,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
  treePoints = new THREE.Points(geo, mat);
  treePoints.frustumCulled = false;
  treeRoot.add(treePoints);
  buildNameHalo(name);
}

/** 底部同心光环 */
function buildGroundRings() {
  ringGroup = new THREE.Group();
  ringMats = [];
  const radii = [2.6, 3.4, 4.3, 5.4];
  // 中性白光点贴图，光环颜色由配色主题决定
  const glowTex = radialTexture("rgba(255,255,255,0.95)", "rgba(255,255,255,0.34)", "rgba(255,255,255,0)");
  radii.forEach((radius, ri) => {
    const count = 900 + ri * 250;
    const pos = new Float32Array(count * 3);
    const sizes = new Float32Array(count);
    for (let i = 0; i < count; i++) {
      const a = (i / count) * Math.PI * 2 + rand(-0.01, 0.01);
      const r = radius + rand(-0.12, 0.12);
      pos[i * 3] = Math.cos(a) * r;
      pos[i * 3 + 1] = TREE_BOTTOM - 0.15 + rand(-0.05, 0.05);
      pos[i * 3 + 2] = Math.sin(a) * r;
      sizes[i] = rand(0.7, 1.5);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    geo.setAttribute("aSize", new THREE.BufferAttribute(sizes, 1));
    const mat = new THREE.PointsMaterial({
      color: 0xff8ec5,
      size: 0.16, map: glowTex, transparent: true, opacity: 0.7,
      blending: THREE.AdditiveBlending, depthWrite: false, sizeAttenuation: true,
    });
    ringMats.push(mat);
    const ring = new THREE.Points(geo, mat);
    ring.userData.speed = (ri % 2 === 0 ? 1 : -1) * (0.03 + ri * 0.012);
    ringGroup.add(ring);
  });
  treeRoot.add(ringGroup);
}

/** 树顶发光心形（替代实心灯泡） */
function buildTopHeart() {
  heartGroup = new THREE.Group();
  const pts = [];
  for (let i = 0; i < 1400; i++) {
    const t = Math.random() * Math.PI * 2;
    const x = 16 * Math.pow(Math.sin(t), 3);
    const y = 13 * Math.cos(t) - 5 * Math.cos(2 * t) - 2 * Math.cos(3 * t) - Math.cos(4 * t);
    pts.push(x * 0.028 + rand(-0.02, 0.02), y * 0.028 + rand(-0.02, 0.02), rand(-0.06, 0.06));
  }
  const pos = new Float32Array(pts);
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  const mat = new THREE.PointsMaterial({
    color: 0xff9fc4, size: 0.13, map: radialTexture("rgba(255,255,255,1)", "rgba(255,160,200,0.4)", "rgba(255,120,180,0)"),
    transparent: true, opacity: 0.95, blending: THREE.AdditiveBlending, depthWrite: false,
  });
  heartGroup.add(new THREE.Points(geo, mat));
  heartGroup.position.set(0, TREE_BOTTOM + TREE_H + 0.55, 0);

  heartLight = new THREE.PointLight(0xffb0cf, 3.5, 22, 1.8);
  heartGroup.add(heartLight);

  heartGlow = new THREE.Sprite(new THREE.SpriteMaterial({
    map: radialTexture("rgba(255,225,240,0.95)", "rgba(255,150,195,0.4)", "rgba(255,120,180,0)"),
    color: 0xffc8de, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, opacity: 0.85,
  }));
  heartGlow.scale.set(3.6, 3.6, 1);
  heartGroup.add(heartGlow);

  // 第二层更大更淡的外晕，营造柔和光雾
  const heartAura = new THREE.Sprite(new THREE.SpriteMaterial({
    map: radialTexture("rgba(255,200,225,0.5)", "rgba(255,140,190,0.18)", "rgba(255,120,180,0)"),
    color: 0xffd0e2, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, opacity: 0.5,
  }));
  heartAura.scale.set(6.2, 6.2, 1);
  heartGroup.add(heartAura);

  treeRoot.add(heartGroup);
}

/* ============================================================
   三·五、背景飘雪（独立于 treeRoot：不随树旋转/缩放/聚散）
   ============================================================ */
let snowLayers = [];
function buildSnow() {
  // 两层雪：远处细密小雪粒 + 近处少量大而柔的雪花，形成景深
  const texFine = radialTexture("rgba(255,255,255,0.95)", "rgba(236,246,255,0.5)", "rgba(220,240,255,0)");
  const texBig = radialTexture("rgba(255,255,255,0.72)", "rgba(240,248,255,0.26)", "rgba(230,245,255,0)");
  const makeLayer = (count, size, opacity, speedMin, speedMax, zMin, zMax) => {
    const pos = new Float32Array(count * 3);
    const data = new Float32Array(count * 3);   // [下落速度, 摆动幅度, 相位]
    for (let i = 0; i < count; i++) {
      const j = i * 3;
      pos[j] = rand(-17, 17);
      pos[j + 1] = rand(-8, 13);
      pos[j + 2] = rand(zMin, zMax);
      data[j] = rand(speedMin, speedMax);
      data[j + 1] = rand(0.25, 0.95);
      data[j + 2] = rand(0, Math.PI * 2);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    const mat = new THREE.PointsMaterial({
      color: 0xf4f9ff, size, map: count > 400 ? texFine : texBig,
      transparent: true, opacity, depthWrite: false,
      blending: THREE.AdditiveBlending, sizeAttenuation: true,
    });
    const points = new THREE.Points(geo, mat);
    points.frustumCulled = false;
    scene.add(points);
    return { points, geo, pos, data, count };
  };
  snowLayers = [
    makeLayer(720, 0.24, 0.80, 0.55, 1.15, -7, 4),     // 远处细雪
    makeLayer(110, 0.70, 0.42, 0.32, 0.78, -2, 8),     // 近处大雪花
  ];
}
function updateSnow(time, dt) {
  for (const layer of snowLayers) {
    const { geo, pos, data, count } = layer;
    for (let i = 0; i < count; i++) {
      const j = i * 3;
      const speed = data[j], amp = data[j + 1], ph = data[j + 2];
      pos[j + 1] -= speed * dt;                                        // 缓缓下落
      pos[j] += Math.sin(time * 0.55 + ph) * amp * 0.45 * dt;          // 左右轻摆
      pos[j + 2] += Math.sin(time * 0.4 + ph * 1.7) * amp * 0.22 * dt; // 随气流轻微前后漂
      if (pos[j + 1] < -8.5) {                                         // 落到底部后回到顶部重新飘
        pos[j + 1] = 13.5;
        pos[j] = rand(-17, 17);
        pos[j + 2] = rand(-7, 8);
      }
    }
    geo.attributes.position.needsUpdate = true;
  }
}

function buildStars() {
  const N = 1600;
  const pos = new Float32Array(N * 3), col = new Float32Array(N * 3);
  const warm = new THREE.Color(0xffd0e4), cool = new THREE.Color(0xff9ecb), white = new THREE.Color(0xffffff);
  for (let i = 0; i < N; i++) {
    const r = rand(35, 100), th = Math.random() * Math.PI * 2, ph = Math.acos(2 * Math.random() - 1);
    pos[i * 3] = Math.sin(ph) * Math.cos(th) * r;
    pos[i * 3 + 1] = Math.cos(ph) * r;
    pos[i * 3 + 2] = Math.sin(ph) * Math.sin(th) * r;
    // 粉色系层次：多数纯白，少量柔粉与浅玫粉
    const roll = Math.random();
    const base = roll < 0.12 ? warm : roll < 0.3 ? cool : white;
    const w = rand(0.35, 1);
    col[i * 3] = base.r * w; col[i * 3 + 1] = base.g * w; col[i * 3 + 2] = base.b * w;
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  g.setAttribute("color", new THREE.BufferAttribute(col, 3));
  scene.add(new THREE.Points(g, new THREE.PointsMaterial({
    size: 0.62, vertexColors: true, transparent: true, opacity: 0.78,
    sizeAttenuation: true, depthWrite: false, blending: THREE.AdditiveBlending,
    map: radialTexture("rgba(255,255,255,1)", "rgba(255,255,255,0.25)", "rgba(255,255,255,0)"),
  })));
}

/* ============================================================
   四、照片（相框 + 光晕 + 各自出场动效）
   ============================================================ */
const ENTRANCES = [
  (p) => ({ s: 0.25 + 0.75 * smoothstep(0, 1, p) + Math.sin(p * Math.PI) * 0.28, ry: 0, rz: 0, y: 0, o: smoothstep(0, 0.25, p) }),
  (p) => ({ s: smoothstep(0, 1, p), ry: (1 - p) * Math.PI, rz: 0, y: 0, o: smoothstep(0, 0.4, p) }),
  (p) => ({ s: smoothstep(0, 1, p), ry: 0, rz: (1 - p) * Math.PI * 2, y: (1 - p) * 5, o: smoothstep(0, 0.5, p) }),
  (p) => ({ s: 1, ry: p < 0.5 ? (0.5 - p) * Math.PI * 2 : 0, rz: 0, y: 0, o: smoothstep(0, 0.2, p) }),
  (p) => {
    const c = 1.70158, c3 = c + 1;
    const e = 1 + c3 * Math.pow(p - 1, 3) + c * Math.pow(p - 1, 2);
    return { s: clamp(e, 0, 1.45), ry: 0, rz: 0, y: (1 - p) * -2, o: smoothstep(0, 0.3, p) };
  },
  (p) => ({ s: smoothstep(0, 1, p) * (1 + Math.sin(p * Math.PI * 3) * 0.06), ry: 0, rz: (1 - p) * 0.5, y: (1 - p) * -3.5, o: smoothstep(0, 0.45, p) }),
];

// 照片光晕贴图所有照片共用一张，避免每张照片重复生成 canvas 与 GPU 纹理
let photoGlowTex = null;
function getPhotoGlowTex() {
  return photoGlowTex || (photoGlowTex = radialTexture("rgba(255,240,220,0.9)", "rgba(255,200,150,0.35)", "rgba(255,170,110,0)"));
}

function createPhotoObject(rec) {
  const glowTex = getPhotoGlowTex();
  const tex = frameTexture(rec.src, rec.caption);
  const group = new THREE.Group();
  const plane = new THREE.Mesh(
    new THREE.PlaneGeometry(0.82, 1.02),
    new THREE.MeshBasicMaterial({ map: tex, transparent: true, side: THREE.DoubleSide, toneMapped: false })
  );
  const halo = new THREE.Mesh(
    new THREE.PlaneGeometry(1.9, 2.1),
    new THREE.MeshBasicMaterial({ map: glowTex, transparent: true, opacity: 0.4, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide })
  );
  halo.position.z = -0.05;
  group.add(halo, plane);
  treeRoot.add(group);

  // 随机挂在树上（不同高度、不同角度）
  const t = rand(0.14, 0.88);
  const tree = treePoint(t, rand(0, Math.PI * 2), rand(0.15, 0.55));
  const sc = scatterPoint();
  const obj = {
    id: rec.id, group, plane, halo, tex,
    tx: tree.x, ty: tree.y, tz: tree.z,
    sx: sc.x, sy: sc.y, sz: sc.z,
    baseRotY: rand(-0.3, 0.3), phase: rand(0, 6.28),
    style: rec.id % ENTRANCES.length,
    enterStart: elapsedTime,
    enterDur: rand(0.85, 1.35),
    highlight: 0, highlightTarget: 0,
  };
  rec._obj = obj;
  photoObjects.push(obj);
  return obj;
}

export function addPhoto(src, caption) {
  const rec = { id: nextPhotoId(), src, caption: caption || "圣诞回忆" };
  photos.push(rec);
  if (booted) createPhotoObject(rec);
  bus.emit("photo:added", rec);
  return rec;
}
export function removePhoto(id) {
  const i = photos.findIndex(p => p.id === id);
  if (i >= 0) photos.splice(i, 1);
  const oi = photoObjects.findIndex(o => o.id === id);
  if (oi >= 0) {
    const o = photoObjects[oi];
    treeRoot.remove(o.group);
    o.plane.geometry.dispose(); o.plane.material.dispose();
    // 光晕贴图是共享的（getPhotoGlowTex），这里只释放几何体与材质，不 dispose 共享纹理
    o.halo.geometry.dispose(); o.halo.material.dispose();
    o.tex.dispose();
    photoObjects.splice(oi, 1);
  }
  bus.emit("photo:removed", id);
}
export function highlightPhoto(id, on) {
  const o = photoObjects.find(x => x.id === id);
  if (o) o.highlightTarget = on ? 1 : 0;
}

/* ============================================================
   五、主循环
   ============================================================ */
let lastPalettePulse = 0;
let spreadCur = 0;
let scaleCur = 1;
let spinApplied = 0;   // 已跟随到的手掌累计旋转角（对应 gesture.spinTotal）
let fadeCur = 1;   // 整体淡出：1=完整显示，≈0=隐去（旧文案时）
let morphCur = 0;  // 0=树/散开形态 … 1=聚成名字文字
let bflyCur = 0;   // 0=树/散开形态 … 1=聚成蝴蝶编队
let nameStageClock = 0;  // OK 触发后经过的时间：先聚成蝴蝶，再拼成文字

// 视觉平滑参数（1/s）：越大越跟手，越小越柔和
const SPREAD_RATE = 8.0;           // 聚散跟随（调快，手势聚散更跟手）
const SCALE_RATE = 9.0;            // 整体缩放跟随（调快）
const FADE_HIDE_RATE = 4.5;        // 旧文案出现时粒子隐去
const FADE_SHOW_RATE = 3.2;        // 文案收起后粒子恢复
const MORPH_IN_RATE = 4.8;         // 聚成文字的速度（约 0.4s 成形）
const MORPH_OUT_RATE = 3.4;        // 文字散去、回到树的速度
const BFLY_IN_RATE = 4.2;          // 聚成蝴蝶编队的速度（约 0.4s）
const BFLY_OUT_RATE = 3.2;         // 蝴蝶散去、回到树的速度
const BUTTERFLY_HOLD_S = 1.25;     // 蝴蝶成形后停留多久，再飞向文字
const PHOTO_HIGHLIGHT_RATE = 4.0;  // 照片高亮过渡

function updatePhotos(time, fade, dt) {
  const hiK = 1 - Math.exp(-dt * PHOTO_HIGHLIGHT_RATE);
  for (const o of photoObjects) {
    let s = 1, ry = 0, rz = 0, oy = 0, opa = 1;
    if (o.enterStart >= 0) {
      const p = clamp((time - o.enterStart) / o.enterDur);
      const st = ENTRANCES[o.style](p);
      s = st.s; ry = st.ry; rz = st.rz; oy = st.y; opa = st.o;
      if (p >= 1) o.enterStart = -1;
    }
    o.highlight += (o.highlightTarget - o.highlight) * hiK;
    const k = clamp(spreadCur, 0, 1);
    const bob = Math.sin(time * 0.9 + o.phase) * 0.12;
    o.group.position.set(
      lerp(o.tx, o.sx, k),
      lerp(o.ty, o.sy, k) + oy + bob,
      lerp(o.tz, o.sz, k)
    );
    o.group.scale.setScalar(s * (1 + 0.35 * o.highlight));
    o.group.lookAt(camera.position);
    o.group.rotateY(o.baseRotY + ry);
    o.group.rotateZ(rz);
    o.plane.material.opacity = opa * fade;
    o.halo.material.opacity = ((0.28 + 0.14 * Math.sin(time * 1.8 + o.phase)) * opa + o.highlight * 0.45) * fade;
  }
}

/** 推进一帧：手势/时间 → 形态参数 → uniform → 渲染 */
function advance(dt) {
  elapsedTime += dt;
  const time = elapsedTime;

  // 比 V（✌️）→ 切换下一套配色（脉冲由 app.js 规则层在确认手势时发出）
  if (gesture.victoryPulse !== lastPalettePulse) {
    lastPalettePulse = gesture.victoryPulse;
    applyPalette(paletteIndex + 1);
  }
  // 配色平滑过渡：旧颜色 → 新颜色（约 0.45s），同时推进光波进度
  if (paletteBlend < 1 && paletteFrom && paletteTo && treeColorsAttr) {
    paletteBlend = Math.min(1, paletteBlend + dt / PALETTE_BLEND_S);
    const e = paletteBlend * paletteBlend * (3 - 2 * paletteBlend);
    const arr = treeColorsAttr.array;
    for (let i = 0, n = arr.length; i < n; i++) arr[i] = paletteFrom[i] + (paletteTo[i] - paletteFrom[i]) * e;
    treeColorsAttr.needsUpdate = true;
    if (paletteBlend >= 1) { paletteFrom = paletteTo = null; }
  }
  if (paletteWaveCur < 1) paletteWaveCur = Math.min(1, paletteWaveCur + dt / 0.9);

  // 手势 → 形态
  let target = smoothstep(0.16, 0.82, gesture.openness);
  if (!gesture.handPresent) target = 0;
  if (gesture.pinch) target = Math.max(target, 0.9);   // 捏合：保持散开
  if (gesture.ok) target = 1;                          // OK：粒子彻底四散
  if (gesture.nameActive) target = 0;                  // 名字成形期间从树形直接汇聚，不先散开
  spreadCur += (target - spreadCur) * (1 - Math.exp(-dt * SPREAD_RATE));

  // OK 手势两段式：树 → 蝴蝶（扇翅停留）→ 文字；收回时反向：文字 → 蝴蝶 → 树
  if (gesture.nameActive) {
    nameStageClock += dt;
    bflyCur += (1 - bflyCur) * (1 - Math.exp(-dt * BFLY_IN_RATE));
    const textTarget = nameStageClock >= BUTTERFLY_HOLD_S ? 1 : 0;
    morphCur += (textTarget - morphCur) * (1 - Math.exp(-dt * (textTarget > morphCur ? MORPH_IN_RATE : MORPH_OUT_RATE)));
  } else {
    nameStageClock = 0;
    morphCur += (0 - morphCur) * (1 - Math.exp(-dt * MORPH_OUT_RATE));
    const bflyTarget = morphCur < 0.25 ? 0 : 1;
    bflyCur += (bflyTarget - bflyCur) * (1 - Math.exp(-dt * (bflyTarget > bflyCur ? BFLY_IN_RATE : BFLY_OUT_RATE)));
  }

  // 整体淡出：OK 文案展示期间粒子几乎隐去，让文案成为绝对主角
  let fadeTarget = 1;
  if (gesture.wishActive) fadeTarget = 0.06;          // 文案：粒子隐去
  fadeCur += (fadeTarget - fadeCur) * (1 - Math.exp(-dt * (gesture.wishActive ? FADE_HIDE_RATE : FADE_SHOW_RATE)));

  const sTarget = gesture.handPresent ? clamp(gesture.scale, 0.55, 1.75) : 1;
  scaleCur += (sTarget - scaleCur) * (1 - Math.exp(-dt * SCALE_RATE));
  treeRoot.scale.setScalar(scaleCur);

  // 旋转：基础缓慢旋转 + 手掌旋转直接映射（1:1 角度跟随）+ OK 时轻微加速。
  // 目标角与已应用角之差按高响应追平（约 40ms），停手即停、不滑行。
  const spinBoost = gesture.ok ? 0.5 : 0;
  const baseSpin = gesture.handPresent ? 0.018 : 0.06;
  const spinDelta = (gesture.spinTotal - spinApplied) * (1 - Math.exp(-dt * 26));
  spinApplied += spinDelta;
  treeRoot.rotation.y += spinDelta + dt * (baseSpin + spreadCur * 0.12 + spinBoost);
  // 角度回绕到 [-2π, 2π]，长时间运行也不会累积浮点误差
  if (treeRoot.rotation.y > Math.PI * 2) treeRoot.rotation.y -= Math.PI * 2;
  else if (treeRoot.rotation.y < -Math.PI * 2) treeRoot.rotation.y += Math.PI * 2;
  treeRoot.position.y = Math.sin(time * 0.7) * 0.1;

  // 更新 shader uniform（位置插值全在 GPU）
  treeUniforms.uSpread.value = spreadCur;
  treeUniforms.uTime.value = time;
  treeUniforms.uFade.value = fadeCur;
  treeUniforms.uPaletteWave.value = paletteWaveCur;
  treeUniforms.uMorph.value = morphCur;
  treeUniforms.uButterfly.value = bflyCur;
  treeUniforms.uTextYaw.value = -treeRoot.rotation.y;              // 抵消树的旋转，名字始终正对镜头
  treeUniforms.uTextScale.value = 1 / Math.max(scaleCur, 0.01);   // 抵消整体缩放，名字大小恒定
  // 按当前屏幕宽高比适配：文字宽度不超过可视宽度的 90%，窄屏自动等比缩小
  const visibleW = 2 * 19 * Math.tan((camera.fov * Math.PI / 360)) * camera.aspect;
  const textFit = Math.min(1, (visibleW * 0.9) / nameBaseW);
  treeUniforms.uTextFit.value = textFit;
  if (nameHalo) nameHalo.scale.setScalar(textFit);

  // 光环随散开淡入并反向缓慢旋转（跟随整体淡出）
  for (const r of ringGroup.children) {
    r.rotation.y += dt * r.userData.speed * (1 + spreadCur);
    r.material.opacity = (0.35 + spreadCur * 0.4) * fadeCur;
  }

  // 心形呼吸（跟随整体淡出）
  const pulse = 0.85 + 0.15 * Math.sin(time * 2.1);
  heartLight.intensity = (2.8 + pulse * 1.2) * fadeCur;
  heartGlow.material.opacity = (0.6 + pulse * 0.3) * fadeCur;
  heartGlow.scale.setScalar(3.0 + pulse * 0.5);
  heartGroup.rotation.z = Math.sin(time * 0.5) * 0.06;

  // 文字光晕：随粒子成形淡入，带轻微呼吸；其余时间完全隐藏
  if (nameHalo && nameHaloMat) {
    nameHalo.visible = morphCur > 0.01;
    nameHaloMat.opacity = morphCur * (0.10 + 0.04 * Math.sin(time * 1.5));
  }

  updatePhotos(time, fadeCur, dt);
  updateSnow(time, dt);
  controls.update();
  renderer.render(scene, camera);
}

function animate() {
  requestAnimationFrame(animate);
  const rawDt = clock.getDelta();
  const dt = Math.min(rawDt, 0.05);
  sampleFrameTime(rawDt);
  advance(dt);
}

/* ============================================================
   六、启动
   ============================================================ */
/* ---- 自适应渲染分辨率：帧率吃紧时自动降一档内部分辨率，优先保证流畅 ---- */
const DPR_MAX = 2;
const QUALITY_STEPS = [1, 0.85, 0.7];   // 内部渲染倍率档位（越小越省 GPU）
let baseDpr = 1;
let qualityIdx = 0;
let ftSum = 0, ftCount = 0, qualityHold = 0;

/** 当前实际使用的像素比（保证点精灵大小与屏幕视觉一致） */
function displayDpr() {
  return Math.max(0.75, baseDpr * (QUALITY_STEPS[qualityIdx] ?? 1));
}

function applyRenderScale() {
  if (!renderer) return;
  const dpr = displayDpr();
  renderer.setPixelRatio(dpr);
  renderer.setSize(window.innerWidth, window.innerHeight, false);
  if (treeUniforms) treeUniforms.uDpr.value = dpr;
}

/** 主循环每帧调用：按约 0.8s 窗口统计平均帧间隔，带滞回地升降档 */
function sampleFrameTime(rawDt) {
  if (!(rawDt > 0) || rawDt > 0.1) { ftSum = 0; ftCount = 0; return; } // 切后台/暂停的长帧不计入
  ftSum += rawDt; ftCount++;
  if (ftSum < 0.8) return;
  const avg = ftSum / ftCount;
  ftSum = 0; ftCount = 0;
  if (qualityHold > 0) { qualityHold--; return; }
  if (avg > 1 / 28 && qualityIdx < QUALITY_STEPS.length - 1) {
    qualityIdx++; applyRenderScale(); qualityHold = 2;   // 持续低于约 28fps：降一档
  } else if (avg < 1 / 55 && qualityIdx > 0) {
    qualityIdx--; applyRenderScale(); qualityHold = 2;   // 恢复到约 55fps 以上：提回一档
  }
}
if (typeof document !== "undefined") {
  document.addEventListener("visibilitychange", () => { ftSum = 0; ftCount = 0; });
}

export function bootScene() {
  if (booted) return;
  booted = true;

  const canvas = document.getElementById("scene-canvas");
  renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: false, powerPreference: "high-performance" });
  baseDpr = Math.min(window.devicePixelRatio || 1, DPR_MAX);
  qualityIdx = 0;
  ftSum = 0; ftCount = 0; qualityHold = 0;
  renderer.setPixelRatio(displayDpr());
  renderer.setSize(window.innerWidth, window.innerHeight, false);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.15;

  scene = new THREE.Scene();
  scene.background = new THREE.Color(0x12060f);
  scene.fog = new THREE.FogExp2(0x12060f, 0.006);

  camera = new THREE.PerspectiveCamera(55, window.innerWidth / window.innerHeight, 0.1, 400);
  camera.position.set(0, 1.2, 19);

  controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true;
  controls.dampingFactor = 0.06;
  controls.enablePan = false;
  controls.minDistance = 8;
  controls.maxDistance = 34;
  controls.maxPolarAngle = Math.PI * 0.88;
  controls.target.set(0, 0.4, 0);

  clock = new THREE.Clock();

  treeRoot = new THREE.Group();
  scene.add(treeRoot);

  buildStars();
  buildSnow();
  buildTreeParticles();
  buildGroundRings();
  buildTopHeart();
  applyPalette(paletteIndex, true);   // 光环材质建好后同步一次当前配色

  // 照片由 app.js 在启动时从 /api/photos 自动加载，这里不再塞默认示例图。
  // 若调用方已提前 addPhoto（如 localStorage 恢复），则正常创建其 3D 对象。
  photos.forEach(createPhotoObject);

  window.addEventListener("resize", () => {
    camera.aspect = window.innerWidth / window.innerHeight;
    camera.updateProjectionMatrix();
    baseDpr = Math.min(window.devicePixelRatio || 1, DPR_MAX);
    applyRenderScale();
  });

  animate();
  console.log("✅ 螺旋发光粒子场景就绪");
}
