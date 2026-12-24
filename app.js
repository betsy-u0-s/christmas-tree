// ============================================================
// app.js — MediaPipe 手势识别 + 全部 UI 交互
// ============================================================
import { bootScene, addPhoto, removePhoto, highlightPhoto } from "./main.js";
import { HandLandmarker, FilesetResolver } from "./vendor/mediapipe/vision_bundle.mjs";
import { gesture, photos, bus, clamp, lerp, smoothstep, dist } from "./store.js";
import { recognize, applyTakeover, updateTrainer, initTrainer, showTrainer, resetRecognition, setPreviewMode, config as learnConfig, angleAt } from "./gesture-learn.js";
import { BuiltinBgm } from "./bgm-synth.js";

console.log("✅ app.js loaded");

/* --------------------- DOM --------------------- */
const $ = (id) => document.getElementById(id);
const root = $("experience");
const els = {
  intro: $("intro"),
  startCamera: $("start-camera"),
  startLabel: $("start-camera-label"),
  startDemo: $("start-demo"),
  loadStatus: $("load-status"),
  loadStatusText: $("load-status-text"),
  cameraPanel: $("camera-panel"),
  cameraClose: $("camera-close"),
  cameraToggle: $("camera-toggle"),
  musicBtn: $("music-btn"),
  bgm: $("bgm"),
  webcam: $("webcam"),
  overlay: $("hand-overlay"),
  handCount: $("hand-count"),
  videoPlaceholder: $("video-placeholder"),
  gestureTitle: $("gesture-title"),
  gestureSub: $("gesture-sub"),
  gestureMeter: $("gesture-meter"),
  gestureDock: $("gesture-dock"),
  trail: $("trail-canvas"),
  fullscreen: $("fullscreen-btn"),
  memoryBtn: $("memory-btn"),
  memoryPanel: $("memory-panel"),
  memoryScrim: $("panel-scrim"),
  memoryClose: $("memory-close"),
  memoryList: $("memory-list"),
  memoryCount: $("memory-count"),
  dropzone: $("dropzone"),
  fileInput: $("memory-file"),
  textInput: $("memory-text"),
  textAdd: $("memory-add-text"),
  viewer: $("photo-viewer"),
  viewerCard: $("viewer-card"),
  viewerImage: $("focus-image"),
  viewerTitle: $("viewer-title"),
  viewerDesc: $("viewer-desc"),
  viewerClose: $("viewer-close"),
  toast: $("toast"),
  toastText: $("toast-text"),
  dedicationName: $("dedication-name"),
  dedicationEdit: $("dedication-edit"),
  dedicationEditor: $("dedication-editor"),
  dedicationEditorScrim: $("dedication-editor-scrim"),
  dedicationEditorClose: $("dedication-editor-close"),
  dedicationEditorSave: $("dedication-editor-save"),
  dedicationInput: $("dedication-input"),
  dedicationCount: $("dedication-count"),
  dedicationPreviewName: $("dedication-preview-name"),
  cinemaBtn: $("cinema-btn"),
  cinemaExit: $("cinema-exit"),
  welcomeCard: $("welcome-card"),
  welcomeClose: $("welcome-close"),
};

/* --------------------- 状态 --------------------- */
let handLandmarker = null;
let modelResolve;
const modelReady = new Promise((res) => { modelResolve = res; });
let modelOk = false;
let stream = null;
let loopRunning = false;
let lastVideoTime = -1;
let overlayCtx = els.overlay.getContext("2d");
let trailCtx = els.trail.getContext("2d");
const pinchStates = [false, false];
const pointStates = [false, false];   // 指向迟滞状态，防止边界抖动
const extSmooth = [null, null];       // 每只手指伸展度的轻量平滑（手小/离镜头远时关键点抖动更明显）
const okStates = [false, false];      // OK 迟滞状态
// 迟滞「宽松保持」的最长时长：超过就强制过期清零。
// 根因：宽松保持条件让旧手势赖着不走，以前只有「手移出画面」的无手分支才清零，
// 所以切换手势必须把手移出去。现在超时自动过期，切换无需再移手。
const HYST_HOLD_MS = 140;
const pinchSince = [0, 0];
const pointSince = [0, 0];
const okSince = [0, 0];
const okStart = [0, 0];              // 本只手进入 OK 候选状态的起始时间（用于确认保持时长）
const OK_CONFIRM_MS = 280;           // OK 必须连续保持多久才确认（防误触）
const OK_COOLDOWN_MS = 2600;         // 两次 OK 触发名字成形的最小间隔
// 比 V（✌️）→ 换配色（同样带迟滞 + 确认保持，防误触）
const victoryStates = [false, false], victorySince = [0, 0], victoryStart = [0, 0];
const VICTORY_CONFIRM_MS = 150;      // 比 V 保持约 0.15s 即触发，尽量跟手
const COLOR_COOLDOWN_MS = 900;       // 两次换配色之间的最小间隔
let viewerState = { open: false, id: null, anim: null, capAnim: null, closeAnim: null };
let viewerAutoCloseTimer = null;

// OK 手势：粒子聚成名字的展示状态
const NAME_HOLD_MS = 3600;     // 触发后至少展示多久（手势继续比着 OK 则一直保持）
let nameHoldUntil = 0;

// 手势平滑 / 手掌旋转追踪
let smoothOpenness = 0;
let smoothScale = 1;
let spinLastT = 0;             // 上一帧旋掌更新的时间戳
let spinPrevAngle = 0;         // 上一帧手掌朝向角，用于求单帧增量
let smoothSpin = 0;            // 仅用于调试/HUD 的角速度估计
let spinHandIdx = -1;          // 上一帧用于测量旋掌的手，换手时重置角度基准
let spinLastMoveT = 0;         // 最近一次有效旋转的时间（用于旋掌状态保持）
const spinHanded = [0, 0];     // 每只手的旋向基准（由横轴×主轴叉积符号决定，±1）
const SPIN_GAIN = 1.0;         // 角度直接映射：手掌转多少度，树转多少度
const SPIN_SIGN = 1;           // 1 = 屏幕顺时针 → 树俯视顺时针（与手同向）；改 -1 可反向
const SPIN_MIN_DELTA = 0.004;  // 单帧角度变化的最小死区（手大时）；手越小按掌长动态放大
const SPIN_MAX_DELTA = 0.009;  // 小手的动态死区上限（约 0.5°）
const SPIN_DELTA_SCALE = 0.0012; // 死区 ≈ 0.0012 / 掌长(归一化)：手在画面里越小，角度噪声越大

/** 当前手势灵敏度（0.6 很稳 … 1.0 标准 … 1.6 很灵敏），由右侧「手势训练师」面板滑块实时调整 */
function gestureSens() {
  const s = Number(learnConfig.sensitivity);
  return Number.isFinite(s) ? clamp(s, 0.6, 1.6) : 1;
}
/** OK 确认保持时长随灵敏度微调：越灵敏确认越快 */
function okConfirmMs() {
  return Math.round(OK_CONFIRM_MS * clamp(1.15 - 0.3 * (gestureSens() - 1), 0.75, 1.35));
}
/** 比 V 的确认保持时长，同样随灵敏度微调 */
function victoryConfirmMs() {
  return Math.round(VICTORY_CONFIRM_MS * clamp(1.15 - 0.3 * (gestureSens() - 1), 0.75, 1.35));
}
const SPIN_JUMP_LIMIT = 0.5;   // 单帧角度跳变超过约 29° 视为跟踪异常，丢弃该帧
const SPIN_IDLE_MS = 160;      // 停止转动多久后不再算「旋掌」状态
// 手势连续量的平滑速率（1/s，按时间指数平滑，帧率变化时手感一致）
const SMOOTH_OPEN_RATE = 20;       // 有手时：张合度跟随速度（调快，聚散更跟手）
const SMOOTH_SCALE_RATE = 10.5;    // 有手时：缩放跟随速度（调快，缩放更跟手）
const SMOOTH_IDLE_OPEN_RATE = 6.5; // 无手时：张合度/旋转回正速度（原每帧 0.2@30fps ≈ 6.7）
const SMOOTH_IDLE_SCALE_RATE = 4.8;// 无手时：缩放回到 1 的速度（原每帧 0.15@30fps ≈ 4.9）
let gestureLastT = 0;          // 上一帧手势更新的时间戳（用于按时间平滑）
let okPrev = false;          // 上一帧 OK 状态，用于边沿触发
let okCooldownUntil = 0;     // OK 触发冷却
let victoryPrev = false;     // 上一帧比 V 状态，用于边沿触发
let colorCooldownUntil = 0;  // 换配色触发冷却
let currentLandmarks = [];  // 当前帧手部关键点，供全屏追踪可视化使用
let leadHandIdx = 0;        // 主导手索引（做「9」手势检测用）
let trackingVisible = true; // 全屏追踪可视化开关（V 键切换）

const now = () => performance.now();

/** 清空规则层的迟滞状态 / 冷却 / 边沿检测（R 键与训练面板「重置识别」共用） */
function resetRuleState() {
  pinchStates[0] = pinchStates[1] = false;
  pointStates[0] = pointStates[1] = false;
  okStates[0] = okStates[1] = false;
  pinchSince[0] = pinchSince[1] = 0;
  pointSince[0] = pointSince[1] = 0;
  okSince[0] = okSince[1] = 0;
  okStart[0] = okStart[1] = 0;
  victoryStates[0] = victoryStates[1] = false;
  victorySince[0] = victorySince[1] = 0;
  victoryStart[0] = victoryStart[1] = 0;
  okPrev = false;
  okCooldownUntil = 0;
  victoryPrev = false;
  colorCooldownUntil = 0;
  spinLastT = 0;
  smoothSpin = 0;
  smoothOpenness = 0;
  spinHandIdx = -1;
  spinLastMoveT = 0;
  extSmooth[0] = extSmooth[1] = null;
}

/**
 * 一键重置所有手势识别状态。
 * 快速切换手势时，迟滞状态 / 冷却 / 边沿检测可能卡在旧手势上，
 * 以前只能把手移出摄像头框再放进来触发「无手分支」来清零。
 * 现在按 R 直接瞬时清干净，下一帧立刻按新手势重新判定。
 */
function resetGestureState() {
  resetRuleState();
  resetRecognition();           // 清 ML 侧预测/保持/边沿
  showToast("识别状态已重置 · 请重新摆手势", 1500);
}

/* --------------------- 手势调试面板（按 D 键显示/隐藏） --------------------- */
let debugOn = false;
let debugPanel = null;
function ensureDebugPanel() {
  if (debugPanel) return debugPanel;
  debugPanel = document.createElement("div");
  Object.assign(debugPanel.style, {
    position: "fixed", right: "14px", bottom: "14px", zIndex: "99999",
    background: "rgba(8,14,26,.9)", color: "#dfe9ff", padding: "11px 13px",
    borderRadius: "12px", font: "11.5px/1.65 ui-monospace, Menlo, Consolas, monospace",
    border: "1px solid rgba(160,200,255,.28)", backdropFilter: "blur(10px)",
    pointerEvents: "none", minWidth: "250px", whiteSpace: "pre-wrap",
    boxShadow: "0 10px 40px rgba(0,0,0,.45)",
  });
  document.body.appendChild(debugPanel);
  return debugPanel;
}
window.addEventListener("keydown", (e) => {
  if (e.target && /INPUT|TEXTAREA/.test(e.target.tagName)) return;
  if (e.key === "d" || e.key === "D") {
    debugOn = !debugOn;
    const p = ensureDebugPanel();
    p.style.display = debugOn ? "block" : "none";
    if (debugOn) showToast("手势调试面板已开启（再按 D 关闭）", 2200);
  }
  if (e.key === "v" || e.key === "V") {
    trackingVisible = !trackingVisible;
    showToast(trackingVisible ? "手势追踪可视化已开启" : "手势追踪可视化已关闭", 1800);
  }
  if (e.key === "r" || e.key === "R") {
    resetGestureState();
  }
  if (e.key === "p" || e.key === "P") {
    if (learnConfig.previewMode) exitCinema(); else enterCinema();
  }
});

// 训练面板的「重置识别」按钮 → 清规则层迟滞状态（ML 侧已由面板清）
bus.on("ui:reset-gesture", resetRuleState);
function renderDebug(text) {
  if (!debugOn) return;
  ensureDebugPanel().textContent = text;
}

/* ============================================================
   一、Toast
   ============================================================ */
let toastTimer = null;
function showToast(msg, dur = 2600) {
  els.toastText.textContent = msg;
  els.toast.classList.add("is-visible");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => els.toast.classList.remove("is-visible"), dur);
}
bus.on("ui:toast", ({ msg, dur }) => showToast(msg, dur));

// 换配色时的醒目反馈：顶部大号配色横幅 + 整屏主题色光晕一闪
let paletteBannerTimer = null;
bus.on("ui:palette", ({ label, color }) => {
  const banner = document.getElementById("palette-banner");
  const flash = document.getElementById("palette-flash");
  const nameEl = document.getElementById("palette-banner-name");
  if (!banner || !flash || !nameEl) return;
  const col = color || "#ffd6a0";
  nameEl.textContent = label;
  banner.style.setProperty("--palette-glow", col);
  banner.classList.remove("is-visible");
  void banner.offsetWidth;            // 重启动画
  banner.classList.add("is-visible");
  clearTimeout(paletteBannerTimer);
  paletteBannerTimer = setTimeout(() => banner.classList.remove("is-visible"), 1800);
  flash.style.background = `radial-gradient(ellipse at 50% 45%, ${col}66 0%, transparent 62%)`;
  flash.animate([{ opacity: 0.95 }, { opacity: 0 }], { duration: 900, easing: "ease-out" });
});

// 演示 / 无摄像头时，点击底部「比 V 换配色」也能切换（摄像头模式下仍用 V 手势）
const victoryDockItem = document.querySelector('.gesture-item[data-gesture="victory"]');
if (victoryDockItem) {
  victoryDockItem.style.cursor = "pointer";
  victoryDockItem.title = "比 V 手势或点击这里切换配色";
  victoryDockItem.addEventListener("click", () => { gesture.victoryPulse++; });
}

/* ============================================================
   一·五、题字（To: xxx）—— 编辑 / 自适应字号 / 本地保存
   ============================================================ */
const DEDICATION_KEY = "xmas-dedication-v1";
const DEFAULT_DEDICATION = "赵子言";
let dedicationText = DEFAULT_DEDICATION;

// 依据字数与中文占比计算合适的字号，保证长文本不会撑破容器或遮挡圣诞树
function fitName(el, text) {
  const chars = [...(text || "")];
  const n = chars.length;
  // 中文/全角按 1 个宽字符计，英文数字按 0.58 计，得到「视觉宽度」
  const width = chars.reduce((s, c) => s + (/[\u2E80-\u9FFF\uFF00-\uFFEF]/.test(c) ? 1 : 0.58), 0) || 1;
  const isNarrow = window.innerWidth <= 720;
  const maxFont = isNarrow ? 28 : 44;
  const minFont = isNarrow ? 15 : 16;
  // 单行能容纳的视觉字符数（随屏宽变化）；超出后按行数与宽度综合缩小
  const maxLineWidth = isNarrow ? 7 : 9;
  let size = maxFont;
  if (width > maxLineWidth) {
    // 目标：控制在约 3 行内，同时字号不低于 minFont
    size = (maxFont * maxLineWidth * 3) / (width * 2.0);
  }
  size = Math.max(minFont, Math.min(maxFont, Math.round(size)));
  el.style.setProperty("--name-size", size + "px");
  // 长文本改为左对齐更整齐，短文本保持自然
  el.style.letterSpacing = n > 24 ? "0.01em" : "0.03em";
}

function applyDedication(text) {
  dedicationText = (text ?? "").trim();
  els.dedicationName.textContent = dedicationText;
  els.dedicationPreviewName.textContent = dedicationText;
  fitName(els.dedicationName, dedicationText);
  fitName(els.dedicationPreviewName, dedicationText);
}

function saveDedication() {
  const value = els.dedicationInput.value.trim();
  applyDedication(value);
  try { localStorage.setItem(DEDICATION_KEY, dedicationText); } catch (e) { /* 隐私模式下忽略 */ }
  closeDedicationEditor();
  showToast(value ? "这份心意，已刻上这棵树 ✦" : "已清空题字", 2600);
}

function openDedicationEditor() {
  els.dedicationInput.value = dedicationText;
  updateDedicationCount();
  fitName(els.dedicationPreviewName, dedicationText);
  els.dedicationEditor.classList.add("is-open");
  root.classList.add("panel-open");
  setTimeout(() => { els.dedicationInput.focus(); els.dedicationInput.setSelectionRange(999, 999); }, 260);
}
function closeDedicationEditor() {
  els.dedicationEditor.classList.remove("is-open");
  root.classList.remove("panel-open");
}
function updateDedicationCount() {
  const n = els.dedicationInput.value.length;
  els.dedicationCount.textContent = n + " 字";
}

els.dedicationEdit.addEventListener("click", (e) => { e.stopPropagation(); openDedicationEditor(); });
els.dedicationEditorClose.addEventListener("click", closeDedicationEditor);
els.dedicationEditorScrim.addEventListener("click", closeDedicationEditor);
els.dedicationEditorSave.addEventListener("click", saveDedication);
els.dedicationInput.addEventListener("input", () => {
  updateDedicationCount();
  fitName(els.dedicationPreviewName, els.dedicationInput.value);
  els.dedicationPreviewName.textContent = els.dedicationInput.value;
});
els.dedicationInput.addEventListener("keydown", (e) => {
  if ((e.metaKey || e.ctrlKey) && e.key === "Enter") { e.preventDefault(); saveDedication(); }
});
window.addEventListener("resize", () => {
  fitName(els.dedicationName, dedicationText);
  if (els.dedicationEditor.classList.contains("is-open")) fitName(els.dedicationPreviewName, els.dedicationInput.value);
});

// 初始化：读取本地保存的题字
(() => {
  let saved = DEFAULT_DEDICATION;
  try { saved = localStorage.getItem(DEDICATION_KEY) ?? DEFAULT_DEDICATION; } catch (e) { /* 忽略 */ }
  applyDedication(saved);
})();

/* ============================================================
   一·六、背景音乐
   - 优先播放 music/last-christmas.mp3（用户自备的歌曲文件）
   - 文件缺失时自动改用内置合成曲目（bgm-synth.js：公版圣诞颂歌 + 原创小曲，循环轮播）
   - 进入体验（点「开启摄像头」/「无摄像头漫游」）后开始播放并淡入
   - 顶栏音符按钮可随时开关，状态记在本地
   ============================================================ */
const BGM_KEY = "xmas-bgm-v1";
const BGM_VOLUME = 0.55;
let bgmWanted = true;        // 用户希望的开关状态（本地记忆）
let bgmMode = "none";        // "file" 自备歌曲 | "synth" 内置合成 | "none" 均不可用
let bgmFadeTimer = 0;
let experienceEntered = false;

const builtinBgm = new BuiltinBgm();
builtinBgm.onTrack = () => updateMusicBtn();

function updateMusicBtn() {
  const btn = els.musicBtn, bgm = els.bgm;
  if (!btn) return;
  const ready = bgmMode !== "none";
  const on = bgmWanted && ready;
  const playing = bgmMode === "file"
    ? !!(bgm && !bgm.paused)
    : bgmMode === "synth" && builtinBgm.playing;
  btn.classList.toggle("is-off", !on);
  btn.classList.toggle("is-playing", playing);
  btn.setAttribute("aria-pressed", String(on));
  btn.disabled = !ready;
  if (!ready) {
    btn.title = "当前浏览器不支持背景音乐";
  } else if (bgmMode === "file") {
    btn.title = on ? "关闭背景音乐" : "开启背景音乐";
  } else {
    btn.title = `${on ? "关闭" : "开启"}背景音乐 · 内置曲目：${builtinBgm.trackName}`;
  }
}

/** 音量渐变（淡入/淡出），淡出到 0 后暂停（仅用于自备 mp3） */
function fadeBgm(to, ms = 700) {
  const bgm = els.bgm;
  if (!bgm) return;
  clearInterval(bgmFadeTimer);
  bgmFadeTimer = 0;
  const from = bgm.volume, steps = Math.max(1, Math.round(ms / 40));
  let i = 0;
  bgmFadeTimer = setInterval(() => {
    i++;
    const p = Math.min(1, i / steps);
    bgm.volume = clamp(from + (to - from) * p, 0, 1);
    if (p >= 1) {
      clearInterval(bgmFadeTimer);
      bgmFadeTimer = 0;
      if (to <= 0) bgm.pause();
    }
  }, 40);
}

/** 自动播放被浏览器拦截时：用户第一次点击/按键任意位置就解锁起播 */
let bgmUnlockArmed = false;
function armBgmUnlock() {
  if (bgmUnlockArmed) return;
  bgmUnlockArmed = true;
  const unlock = () => { disarmBgmUnlock(); tryPlayBgm(); };
  window.addEventListener("pointerdown", unlock, true);
  window.addEventListener("keydown", unlock, true);
  window.addEventListener("touchstart", unlock, { capture: true, passive: true });
  bgmUnlockHandler = unlock;
}
let bgmUnlockHandler = null;
function disarmBgmUnlock() {
  if (!bgmUnlockArmed || !bgmUnlockHandler) return;
  bgmUnlockArmed = false;
  window.removeEventListener("pointerdown", bgmUnlockHandler, true);
  window.removeEventListener("keydown", bgmUnlockHandler, true);
  window.removeEventListener("touchstart", bgmUnlockHandler, true);
  bgmUnlockHandler = null;
}

/** 立即尝试播放；在用户手势内调用或用户已与页面交互过时不会被拦截 */
function tryPlayBgm() {
  if (!bgmWanted || bgmMode === "none") return;
  if (bgmMode === "file") {
    const bgm = els.bgm;
    if (!bgm || !bgm.paused) return;
    const p = bgm.play();
    if (p && p.then) {
      p.then(() => { disarmBgmUnlock(); bgm.volume = 0; fadeBgm(BGM_VOLUME, 1400); updateMusicBtn(); })
        .catch(() => { armBgmUnlock(); updateMusicBtn(); });
    }
  } else if (bgmMode === "synth") {
    builtinBgm.start().then(updateMusicBtn).catch(() => armBgmUnlock());
    if (builtinBgm.ctx && builtinBgm.ctx.state !== "running") armBgmUnlock();
    updateMusicBtn();
  }
}

/** 自备歌曲不可用 → 退回内置合成曲目 */
function useBuiltinBgm() {
  if (bgmMode === "file") return;
  bgmMode = builtinBgm.supported ? "synth" : "none";
  updateMusicBtn();
  if (bgmMode === "synth" && bgmWanted) tryPlayBgm();
}

(() => {
  const bgm = els.bgm;
  try { bgmWanted = localStorage.getItem(BGM_KEY) !== "0"; } catch (e) { /* 忽略 */ }

  if (bgm) {
    bgm.volume = 0;
    bgm.addEventListener("canplay", () => {
      if (bgmMode === "file") return;
      bgmMode = "file";
      if (builtinBgm.playing) builtinBgm.stop();
      updateMusicBtn();
      if (bgmWanted) tryPlayBgm();   // 文件就绪立即起播（放行时连进入体验前的封面页也有音乐）
    });
    bgm.addEventListener("error", () => {
      if (bgmMode !== "file") useBuiltinBgm();
    });
    bgm.addEventListener("play", updateMusicBtn);
    bgm.addEventListener("pause", updateMusicBtn);
  }

  els.musicBtn?.addEventListener("click", () => {
    if (bgmMode === "none") return;
    bgmWanted = !bgmWanted;
    try { localStorage.setItem(BGM_KEY, bgmWanted ? "1" : "0"); } catch (e) { /* 忽略 */ }
    if (bgmWanted) {
      tryPlayBgm();
    } else if (bgmMode === "file") {
      disarmBgmUnlock();
      fadeBgm(0, 450);
    } else {
      disarmBgmUnlock();
      builtinBgm.stop();
    }
    updateMusicBtn();
  });

  // 自备歌曲在脚本加载前就已失败（如 404）→ 走内置曲目；已就绪（如 bfcache 恢复）→ 直接起播
  if (!bgm || bgm.error || bgm.networkState === HTMLMediaElement.NETWORK_NO_SOURCE) {
    useBuiltinBgm();
  } else if (bgm.readyState >= 3) {
    bgmMode = "file";
    updateMusicBtn();
    tryPlayBgm();
  } else {
    updateMusicBtn();
  }

  // 调试句柄：控制台可用 __bgmDebug() 查看当前模式与曲目
  window.__bgmDebug = () => ({ mode: bgmMode, wanted: bgmWanted, entered: experienceEntered, synth: builtinBgm.debug() });
})();

/* ============================================================
   二、加载手部模型
   ============================================================ */
function setStatus(text, kind = "") {
  els.loadStatusText.textContent = text;
  els.loadStatus.classList.toggle("is-ready", kind === "ready");
  els.loadStatus.classList.toggle("is-error", kind === "error");
}

async function loadHandModel() {
  setStatus("正在准备手势识别…");
  const opts = (delegate) => ({
    baseOptions: { modelAssetPath: "./hand_landmarker.task", delegate },
    numHands: 2,
    runningMode: "VIDEO",
    // 阈值略放宽：手较小 / 离镜头稍远时置信度偏低，避免识别忽有忽无
    minHandDetectionConfidence: 0.45,
    minHandPresenceConfidence: 0.45,
    minTrackingConfidence: 0.4,
  });
  try {
    // 本地 WASM 目录；自动探测 SIMD 支持并加载对应文件
    const vision = await FilesetResolver.forVisionTasks("./vendor/mediapipe/wasm");
    try {
      handLandmarker = await HandLandmarker.createFromOptions(vision, opts("GPU"));
    } catch (e) {
      console.warn("GPU 推理不可用，回退 CPU", e);
      // GPU 失败后需要重新获取 wasm 文件集，否则 GPU 上下文可能已污染
      const visionCpu = await FilesetResolver.forVisionTasks("./vendor/mediapipe/wasm");
      handLandmarker = await HandLandmarker.createFromOptions(visionCpu, opts("CPU"));
    }
    modelOk = true;
    setStatus("手势识别已就绪 · 点击开启摄像头", "ready");
  } catch (err) {
    console.error("手势模型加载失败", err);
    modelOk = false;
    setStatus("手势模型加载失败 · 请刷新重试或使用漫游模式", "error");
    showToast("手势模型加载失败，请刷新页面重试", 4500);
  } finally {
    modelResolve?.(modelOk);
  }
}
loadHandModel();

/* ============================================================
   三、手势分类
   ============================================================ */
const CONNECTIONS = [
  [0,1],[1,2],[2,3],[3,4],
  [0,5],[5,6],[6,7],[7,8],
  [5,9],[9,10],[10,11],[11,12],
  [9,13],[13,14],[14,15],[15,16],
  [13,17],[17,18],[18,19],[19,20],[0,17],
];

function classifyHand(lm, handIdx) {
  const wrist = lm[0];
  const scale = Math.max(dist(wrist, lm[9]), 0.02);
  // 灵敏度：ease 为正 → 阈值放宽、更容易触发；为负 → 更严格、更抗误触
  const ease = gestureSens() - 1;
  const fingers = [[5,6,8], [9,10,12], [13,14,16], [17,18,20]];
  const rawExts = [];
  for (const [mcp, pip, tip] of fingers) {
    // ① 角度法：mcp-pip-tip 夹角，越接近 180° 越直
    const deg = angleAt(lm[mcp], lm[pip], lm[tip]);
    const angleExt = clamp((deg - 60) / 82);            // 60°→0, 142°→1
    // ② 距离法：指尖到手腕 / 指根到手腕。伸直时比值明显 >1，弯曲时接近 1
    const mcpD = dist(lm[mcp], wrist);
    const tipD = dist(lm[tip], wrist);
    const distExt = clamp((tipD / (mcpD + 1e-6) - 1.08) / 0.55); // 1.08→0, 1.63→1
    // 融合：角度为主、距离为辅，互补两种失效姿态（侧对镜头 / 指向镜头）
    rawExts.push(clamp(angleExt * 0.7 + distExt * 0.3));
  }
  // 轻量时间平滑（新帧权重 0.55）：小手离得远时关键点抖动更大，平滑后手势判定更稳
  const prevExts = extSmooth[handIdx];
  const exts = rawExts;
  if (prevExts) {
    for (let i = 0; i < 4; i++) {
      prevExts[i] += (rawExts[i] - prevExts[i]) * 0.55;
      exts[i] = prevExts[i];
    }
  } else {
    extSmooth[handIdx] = Float32Array.from(rawExts);
  }
  const openness = (exts[0] + exts[1] + exts[2] + exts[3]) / 4;

  const idx = exts[0];
  const othersMax = Math.max(exts[1], exts[2], exts[3]);
  const othersAvg = (exts[1] + exts[2] + exts[3]) / 3;

  // 食指在 PIP 关节处的弯曲角：伸直约 165°
  const indexBend = angleAt(lm[5], lm[6], lm[8]);
  // 食指指尖相对其余三指尖的「伸出距离」——比 2D 角度更抗手掌侧转
  const tipD = [8, 12, 16, 20].map((i) => dist(lm[i], wrist));
  const indexReach = tipD[0] / ((tipD[1] + tipD[2] + tipD[3]) / 3 + 1e-6);

  // 捏合：拇指尖与食指尖贴近，**且其余手指不是全弯**（全弯=握拳，必须排除）
  // 这是修复「握拳被误判为捏合」的关键：握拳时拇指搭在食指上距离也很近，
  // 但握拳的三指 exts 都很低；真正的捏合/OK 其余三指是伸开的。
  const pinchRatio = dist(lm[4], lm[8]) / scale;
  const fingersCurled = othersAvg < 0.34;   // 其余三指基本都弯着 → 视为握拳倾向
  const tHand = performance.now();
  const wasPinch = pinchStates[handIdx];
  // 严格进入 / 宽松保持；宽松保持超过 HYST_HOLD_MS 未再满足严格条件 → 强制过期
  // 指尖距离比值在手掌较小时噪声会被放大，阈值适当放宽一点以照顾小手；并随灵敏度缩放
  const pinchK = 1 + 0.35 * ease;
  const pinchStrict = pinchRatio < 0.44 * pinchK;
  let pinch = wasPinch ? pinchRatio < Math.min(0.75, 0.62 * pinchK) : pinchStrict;
  if (pinchStrict) pinchSince[handIdx] = tHand;
  else if (wasPinch && tHand - pinchSince[handIdx] > HYST_HOLD_MS) pinch = false;
  if (fingersCurled) pinch = false;          // 握拳优先，绝不判为捏合
  pinchStates[handIdx] = pinch;

  // 标准 OK 手势：拇指(4)+食指(8)捏成圈，中指(12)/无名指(16)/小指(20)三指伸直向上。
  //   判据已收紧，避免日常手型/半握的手误触：
  //   ① 拇指食指指尖贴得够近（pinchRatio < 0.46），成清晰的圈
  //   ② 中/无名/小指三指明显伸直（伸展度 > 0.58）
  //   ③ 食指弯向拇指（exts[0] < 0.58），排除食指伸直只是碰巧凑近拇指的情况
  //   ④ 候选 OK 必须连续保持 OK_CONFIRM_MS 才确认，保持阶段才用略宽的迟滞防抖
  const wasOk = okStates[handIdx];
  const ringClosed = pinchRatio < Math.min(0.68, 0.52 * pinchK);  // 拇指食指成圈（小手噪声大，略放宽）
  const extUp = clamp(0.56 - 0.14 * ease, 0.42, 0.68);
  const indexCurlMax = clamp(0.6 + 0.12 * ease, 0.48, 0.74);
  const threeFingersUp = exts[1] > extUp && exts[2] > extUp && exts[3] > extUp;
  const indexCurled = exts[0] < indexCurlMax;           // 食指弯成圈的一部分
  const okStrict = ringClosed && threeFingersUp && indexCurled;
  const okLoose = pinchRatio < Math.min(0.8, 0.66 * pinchK)
    && exts[1] > extUp - 0.08 && exts[2] > extUp - 0.08 && exts[3] > extUp - 0.08
    && exts[0] < indexCurlMax + 0.08;
  let ok = wasOk ? okLoose : okStrict;
  if (okStrict) okSince[handIdx] = tHand;
  else if (wasOk && tHand - okSince[handIdx] > HYST_HOLD_MS) ok = false;
  if (!ok) okStart[handIdx] = 0;
  else if (!wasOk || okStart[handIdx] === 0) okStart[handIdx] = tHand;
  okStates[handIdx] = ok;                               // 迟滞状态记录「候选 OK」
  ok = ok && tHand - okStart[handIdx] >= okConfirmMs(); // 对外只确认保持够久的 OK

  // 指向（伸食指）：食指指尖明显比其余三指伸得更远，且食指关节够直。
  //   这样即使手掌侧转/其余三指自然半弯，也能稳定识别，不再被误判为「旋掌」。
  //   带迟滞防抖：进入严格、保持宽松。
  const wasPoint = pointStates[handIdx];
  const pointOk = indexBend > 142 - 14 * ease
    && indexReach > 1.18 - 0.1 * ease
    && idx > othersMax + Math.max(0.02, 0.05 - 0.03 * ease);
  const pointKeep = indexBend > 129 - 14 * ease
    && indexReach > 1.1 - 0.08 * ease
    && idx > othersMax + Math.max(0.005, 0.015 - 0.02 * ease);
  let point = wasPoint ? pointKeep : pointOk;
  if (pointOk) pointSince[handIdx] = tHand;
  else if (wasPoint && tHand - pointSince[handIdx] > HYST_HOLD_MS) point = false;
  pointStates[handIdx] = point;

  // 比 V（✌️）→ 切换圣诞树配色：食指 + 中指伸直并分开成 V，无名指 + 小指握起。
  //   判定尽量宽松跟手（小手 / 斜着比 V 也能触发）：
  //   ① 食中指「伸得够直」且明显比无名/小指更伸（相对差，而非死卡绝对值）
  //   ② 指尖间距用 3D 距离（含 z）并按掌长归一化，手掌略侧对镜头时 2D 间距缩水也能识别；
  //      同时要求间距大于并拢两指的约 0.3，避免「两指并拢」误判。
  //   带迟滞 + 短暂确认保持防误触。
  const vUp = clamp(0.50 - 0.14 * ease, 0.34, 0.64);
  const vDown = clamp(0.46 + 0.14 * ease, 0.34, 0.62);
  const vGap2 = dist(lm[8], lm[12]) / scale;
  const vGap3 = Math.hypot(lm[8].x - lm[12].x, lm[8].y - lm[12].y, (lm[8].z || 0) - (lm[12].z || 0)) / scale;
  const vGap = Math.max(vGap2, vGap3 * 0.9);
  const upMin = Math.min(exts[0], exts[1]);
  const downMax = Math.max(exts[2], exts[3]);
  const wasVictory = victoryStates[handIdx];
  const victoryStrict = upMin > vUp && downMax < vDown
    && upMin > downMax + 0.14
    && vGap > 0.36 - 0.06 * ease;
  const victoryLoose = upMin > vUp - 0.12 && downMax < vDown + 0.12
    && upMin > downMax + 0.07
    && vGap > 0.24 - 0.05 * ease;
  let victory = wasVictory ? victoryLoose : victoryStrict;
  if (victoryStrict) victorySince[handIdx] = tHand;
  else if (wasVictory && tHand - victorySince[handIdx] > HYST_HOLD_MS) victory = false;
  if (!victory) victoryStart[handIdx] = 0;
  else if (!wasVictory || victoryStart[handIdx] === 0) victoryStart[handIdx] = tHand;
  victoryStates[handIdx] = victory;
  victory = victory && tHand - victoryStart[handIdx] >= victoryConfirmMs();

  // 互斥：OK(心愿文案) 优先，抑制指向/捏合/比 V，避免一个手势同时触发多种效果。
  if (ok) { point = false; pinch = false; victory = false; }
  if (victory) { point = false; pinch = false; }

  const cx = (lm[0].x + lm[5].x + lm[9].x + lm[13].x + lm[17].x) / 5;
  const cy = (lm[0].y + lm[5].y + lm[9].y + lm[13].y + lm[17].y) / 5;

  // 手掌朝向角（有向、连续，可整圈旋转）：
  // 掌宽横轴（食指/中指根均值 → 无名/小指根均值，四指根平均降噪）与
  // 掌长主轴（腕 → 四指根中心）理论上相差 ±90°，符号由叉积决定（按手锁定）。
  // 每根轴都用多个关键点平均：手小/离得远时角度噪声约减半，旋转更稳。
  // 不再折叠到 ±90°，旋转经过竖直/水平位置时角度不会跳变。
  const ax = (lm[13].x + lm[17].x - lm[5].x - lm[9].x) * 0.5;
  const ay = (lm[13].y + lm[17].y - lm[5].y - lm[9].y) * 0.5;
  const bx = (lm[5].x + lm[9].x + lm[13].x + lm[17].x) * 0.25 - lm[0].x;
  const by = (lm[5].y + lm[9].y + lm[13].y + lm[17].y) * 0.25 - lm[0].y;
  const wH = ax * ax + ay * ay;
  const wL = bx * bx + by * by;
  const cross = ax * by - ay * bx;
  const denom = Math.sqrt(wH * wL);
  if (denom > 1e-6) {
    const c = cross / denom;
    if (Math.abs(c) > 0.35) spinHanded[handIdx] = c > 0 ? 1 : -1;
  }
  const handed = spinHanded[handIdx] || 1;
  const angleH = Math.atan2(ay, ax);
  const angleL = Math.atan2(by, bx) - handed * Math.PI / 2;
  let diff = angleL - angleH;
  while (diff > Math.PI) diff -= Math.PI * 2;
  while (diff < -Math.PI) diff += Math.PI * 2;
  // 按两轴投影长度平方加权：手掌侧对镜头时横轴投影变短、噪声大，
  // 权重自动让给更稳的主轴；正对镜头时两者兼顾。
  const palmAngle = angleH + diff * (wL / (wH + wL + 1e-9));

  return {
    openness, pinch, point, ok, victory, indexBend, indexReach, palmAngle, palmScale: scale, exts, pinchRatio,
    palm: { x: cx, y: cy },
  };
}

function updateGesture(results) {
  const tFrame = now();
  // 按实际帧间隔做指数平滑：摄像头掉帧（如 30→15fps）时阻尼手感不变
  const gDt = gestureLastT ? clamp((tFrame - gestureLastT) / 1000, 1 / 120, 0.1) : 1 / 30;
  gestureLastT = tFrame;
  const list = results.landmarks || [];
  currentLandmarks = list;
  gesture.handCount = list.length;
  gesture.handPresent = list.length > 0;

  if (list.length === 0) {
    const kIdle = 1 - Math.exp(-gDt * SMOOTH_IDLE_OPEN_RATE);
    smoothOpenness += (0 - smoothOpenness) * kIdle;
    smoothScale += (1 - smoothScale) * (1 - Math.exp(-gDt * SMOOTH_IDLE_SCALE_RATE));
    smoothSpin += (0 - smoothSpin) * kIdle;
    gesture.openness = smoothOpenness;
    gesture.pinch = false;
    gesture.point = false;
    gesture.scale = smoothScale;
    gesture.spin = smoothSpin;
    gesture.spinActive = false;
    gesture.ok = false;
    gesture.victory = false;
    okPrev = false;
    victoryPrev = false;
    spinLastT = 0;
    spinHandIdx = -1;
    spinLastMoveT = 0;
    pointStates[0] = pointStates[1] = false;
    pinchStates[0] = pinchStates[1] = false;
    okStates[0] = okStates[1] = false;
    victoryStates[0] = victoryStates[1] = false;
    extSmooth[0] = extSmooth[1] = null;
    pointSince[0] = pointSince[1] = 0;
    pinchSince[0] = pinchSince[1] = 0;
    okSince[0] = okSince[1] = 0;
    okStart[0] = okStart[1] = 0;
    victorySince[0] = victorySince[1] = 0;
    victoryStart[0] = victoryStart[1] = 0;
    gesture.mode = "idle";
    renderDebug("未检测到手\n把手伸到摄像头前试试");
    return list;
  }

  const hs = list.map((lm, i) => classifyHand(lm, i));
  for (let i = hs.length; i < 2; i++) {
    pinchStates[i] = false; pointStates[i] = false; okStates[i] = false; okStart[i] = 0;
    victoryStates[i] = false; victoryStart[i] = 0;
  }

  // 平滑张合度与缩放，消除识别抖动（按时间平滑，跟手又不受帧率影响）
  const rawOpenness = hs.reduce((s, h) => s + h.openness, 0) / hs.length;
  smoothOpenness += (rawOpenness - smoothOpenness) * (1 - Math.exp(-gDt * SMOOTH_OPEN_RATE));
  gesture.openness = smoothOpenness;
  const okNow = hs.some(h => h.ok);
  gesture.pinch = hs.some(h => h.pinch) && !okNow;
  gesture.point = hs.some(h => h.point) && !okNow;
  gesture.ok = okNow;
  const victoryNow = hs.some(h => h.victory) && !okNow;
  gesture.victory = victoryNow;

  // OK 手势 / 比 V：从无到有时各发一次脉冲（带冷却，避免持续触发）
  // 接管模式下交给 ML 层的边沿触发，这里跳过，避免同一手势触发两次
  const tOk = now();
  const mlDriving = learnConfig.takeover && !learnConfig.previewMode;
  if (okNow && !okPrev && tOk > okCooldownUntil && !mlDriving) {
    gesture.okPulse++;
    okCooldownUntil = tOk + OK_COOLDOWN_MS;
  }
  okPrev = okNow;
  if (victoryNow && !victoryPrev && tOk > colorCooldownUntil && !mlDriving) {
    gesture.victoryPulse++;
    colorCooldownUntil = tOk + COLOR_COOLDOWN_MS;
  }
  victoryPrev = victoryNow;

  // 主导手：优先正在指向的，其次捏合的
  let pointerIdx = hs.findIndex(h => h.point);
  if (pointerIdx < 0) pointerIdx = hs.findIndex(h => h.pinch);
  if (pointerIdx < 0) pointerIdx = 0;
  leadHandIdx = pointerIdx;
  const pointer = hs[pointerIdx] || hs[0];
  const okHand = hs.find(h => h.ok) || pointer;

  // —— 手掌顺/逆时针旋转 → 直接映射为树的旋转角度 ——
  // 不再估算角速度（拟合窗口 + 死区 + 平滑会带来延迟、慢转不动、停手滑行）。
  // 改为每帧把掌心朝向角的角度增量直接累加到 spinTotal：
  // 手转多少树就转多少，慢速能精细转、停手即停、反向立即反向。
  const pa = pointer.palmAngle;
  const tNow = now();
  const indexLeading = gesture.point || gesture.pinch || gesture.ok || gesture.victory;
  if (pointerIdx !== spinHandIdx || spinLastT === 0) {
    // 换手 / 首帧：只建立角度基准，不产生增量
    spinHandIdx = pointerIdx;
    spinPrevAngle = pa;
    spinLastT = tNow;
  } else {
    const dtMs = tNow - spinLastT;
    let d = pa - spinPrevAngle;
    if (d > Math.PI) d -= Math.PI * 2;
    else if (d < -Math.PI) d += Math.PI * 2;
    spinPrevAngle = pa;
    spinLastT = tNow;

    // 伸食指 / 捏合 / OK 时掌心角度变化不算旋掌（互斥）；
    // 丢帧太久或单帧大跳变（遮挡、跟踪跳点）丢弃该帧，避免树突然猛转。
    // 死区按手掌在画面中的大小自适应：手越小（掌长越短）角度噪声越大，死区越大。
    const rotSens = 1 + 0.6 * (gestureSens() - 1);   // 越灵敏，旋转死区越小
    const minDelta = Math.max(0.0025,
      clamp(SPIN_DELTA_SCALE / (pointer.palmScale || 0.12), SPIN_MIN_DELTA, SPIN_MAX_DELTA) / rotSens);
    const valid = !indexLeading && dtMs > 0 && dtMs < 180 && Math.abs(d) < SPIN_JUMP_LIMIT;
    if (valid && Math.abs(d) > minDelta) {
      const delta = d * SPIN_GAIN * SPIN_SIGN;
      gesture.spinTotal += delta;
      spinLastMoveT = tNow;
      const instVel = delta / Math.max(dtMs / 1000, 0.008);
      smoothSpin = smoothSpin * 0.55 + instVel * 0.45;
    } else {
      smoothSpin *= 0.55;
    }
  }
  if (tNow - spinLastMoveT > SPIN_IDLE_MS) smoothSpin = 0;
  gesture.spin = smoothSpin;
  gesture.spinActive = !indexLeading && !!spinLastMoveT && tNow - spinLastMoveT < SPIN_IDLE_MS;

  // 镜像到用户看到的画面
  const palmX = 1 - pointer.palm.x;
  const palmY = pointer.palm.y;

  // 双手：手掌间距 → 整体缩放；单手：张合度 → 轻微缩放（均平滑）
  let rawScale;
  if (hs.length >= 2) {
    const span = dist(hs[0].palm, hs[1].palm);
    rawScale = lerp(0.72, 1.62, smoothstep(0.12, 0.68, span));
  } else {
    rawScale = 0.82 + 0.36 * gesture.openness;
  }
  smoothScale += (rawScale - smoothScale) * (1 - Math.exp(-gDt * SMOOTH_SCALE_RATE));
  gesture.scale = smoothScale;

  // 手掌运动路径
  gesture.palmPath.push({ x: palmX, y: palmY, t: now() });
  const cutoff = now() - 1400;
  while (gesture.palmPath.length && gesture.palmPath[0].t < cutoff) gesture.palmPath.shift();
  if (gesture.palmPath.length > 48) gesture.palmPath.shift();

  // 模式优先级：OK > 比 V > 指向 > 捏合 > 旋转 > 握拳/张开
  gesture.mode = gesture.ok ? "ok"
    : gesture.victory ? "victory"
    : gesture.point ? "point"
    : gesture.pinch ? "pinch"
    : gesture.spinActive ? "spin"
    : gesture.openness < 0.32 ? "fist"
    : "open";

  if (debugOn) {
    const fmt = (h, i) => `手${i} 指[${h.exts.map(e => e.toFixed(2)).join(" ")}] ` +
      `弯${h.indexBend.toFixed(0)}° 伸距${(h.indexReach || 0).toFixed(2)} ` +
      `圈${h.pinchRatio.toFixed(2)} ` +
      `${h.point ? "●指" : "○"}${h.pinch ? "捏" : ""}${h.ok ? "OK" : ""}${h.victory ? "V" : ""} 张${h.openness.toFixed(2)}`;
    const lines = hs.map(fmt);
    lines.push(`→ 模式 ${gesture.mode}  指${gesture.point ? "✓" : "✗"} OK${gesture.ok ? "✓" : "✗"} 旋${gesture.spin.toFixed(2)}`);
    lines.push(`OK: 圈<0.52 + 三指>0.56 + 食指弯<0.60，保持${okConfirmMs()}ms`);
    lines.push(`灵敏度 ${Math.round(gestureSens() * 100)}%（右侧训练师面板底部可调）`);
    lines.push(`指: 弯>145° 伸距>1.22`);
    renderDebug(lines.join("\n"));
  }

  return list;
}

/* ============================================================
   四、2D 绘制：手部骨架 + 手掌轨迹
   ============================================================ */
const TAU = Math.PI * 2;
let trailPainted = false;

function drawOverlay(landmarksList) {
  const w = els.overlay.width, h = els.overlay.height;
  overlayCtx.clearRect(0, 0, w, h);
  if (!landmarksList.length) return;
  const accent = gesture.pinch ? "#ffe6a8" : gesture.point ? "#bfe9d3" : "#f0d9a6";
  const lineW = Math.max(2, w / 420);
  const jointR = Math.max(2.4, w / 340);

  landmarksList.forEach((lm, hi) => {
    overlayCtx.globalAlpha = 0.85;
    overlayCtx.lineCap = "round";
    // 所有骨骼连线合成一条路径，一次 stroke（原来每条线各 stroke 一次）
    overlayCtx.strokeStyle = accent;
    overlayCtx.lineWidth = lineW;
    overlayCtx.beginPath();
    for (const [a, b] of CONNECTIONS) {
      overlayCtx.moveTo(lm[a].x * w, lm[a].y * h);
      overlayCtx.lineTo(lm[b].x * w, lm[b].y * h);
    }
    overlayCtx.stroke();
    // 所有关节合成一条路径，一次 fill
    overlayCtx.fillStyle = "rgba(255,232,184,0.9)";
    overlayCtx.beginPath();
    for (const p of lm) {
      const x = p.x * w, y = p.y * h;
      overlayCtx.moveTo(x + jointR, y);
      overlayCtx.arc(x, y, jointR, 0, TAU);
    }
    overlayCtx.fill();
    // 捏合高亮圈
    if (pinchStates[hi]) {
      const x = (lm[4].x + lm[8].x) / 2 * w;
      const y = (lm[4].y + lm[8].y) / 2 * h;
      overlayCtx.beginPath();
      overlayCtx.arc(x, y, 18, 0, TAU);
      overlayCtx.strokeStyle = "rgba(255,226,160,0.9)";
      overlayCtx.lineWidth = 2;
      overlayCtx.stroke();
    }
    overlayCtx.globalAlpha = 1;
  });
}

function resizeTrail() {
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  els.trail.width = Math.floor(window.innerWidth * dpr);
  els.trail.height = Math.floor(window.innerHeight * dpr);
  els.trail.style.width = window.innerWidth + "px";
  els.trail.style.height = window.innerHeight + "px";
  trailCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
  trailPainted = false;   // 画布尺寸变化会清空内容
}
window.addEventListener("resize", resizeTrail);
resizeTrail();

// 全屏视觉：手掌轨迹 + 手部骨架 + 食指指尖准星（镜像坐标，与用户视角一致）
function drawTrail() {
  const W = window.innerWidth, H = window.innerHeight;
  const path = gesture.palmPath;
  const showPath = path.length >= 3;
  const showHands = trackingVisible && currentLandmarks.length > 0;
  // 没有任何可画内容时直接返回；之前画过才清一次，避免空闲时每帧全屏 clearRect
  if (!showPath && !showHands) {
    if (trailPainted) { trailCtx.clearRect(0, 0, W, H); trailPainted = false; }
    return;
  }
  trailPainted = true;
  trailCtx.clearRect(0, 0, W, H);

  // —— 手掌运动轨迹 ——
  if (showPath) {
    for (let i = 1; i < path.length; i++) {
      const a = path[i - 1], b = path[i];
      const age = clamp((now() - b.t) / 1400);
      const alpha = (1 - age) * 0.5;
      if (alpha <= 0) continue;
      trailCtx.beginPath();
      trailCtx.moveTo(a.x * W, a.y * H);
      trailCtx.lineTo(b.x * W, b.y * H);
      trailCtx.strokeStyle = `rgba(255,220,150,${alpha})`;
      trailCtx.lineWidth = (1 - age) * 5 + 1;
      trailCtx.lineCap = "round";
      trailCtx.stroke();
    }
    const last = path[path.length - 1];
    const g = trailCtx.createRadialGradient(last.x * W, last.y * H, 0, last.x * W, last.y * H, 26);
    g.addColorStop(0, "rgba(255,232,180,0.42)");
    g.addColorStop(1, "rgba(255,200,120,0)");
    trailCtx.fillStyle = g;
    trailCtx.beginPath();
    trailCtx.arc(last.x * W, last.y * H, 26, 0, TAU);
    trailCtx.fill();
  }

  if (!showHands) return;

  // media landmark 是摄像头原始坐标（未镜像）；屏幕坐标需 x → 1-x
  const sx = (p) => (1 - p.x) * W;
  const sy = (p) => p.y * H;
  const isPoint = gesture.point;
  const line = isPoint ? "rgba(150,240,205," : "rgba(196,224,255,";
  const dot = isPoint ? "rgba(170,255,220," : "rgba(232,240,255,";

  currentLandmarks.forEach((lm) => {
    // 骨架连线（低透明度，不喧宾夺主）：整只手合成一条路径一次 stroke
    trailCtx.strokeStyle = line + "0.32)";
    trailCtx.lineWidth = 2;
    trailCtx.lineCap = "round";
    trailCtx.beginPath();
    for (const [a, b] of CONNECTIONS) {
      trailCtx.moveTo(sx(lm[a]), sy(lm[a]));
      trailCtx.lineTo(sx(lm[b]), sy(lm[b]));
    }
    trailCtx.stroke();
    // 关节小点：合成一条路径一次 fill
    trailCtx.fillStyle = dot + "0.55)";
    trailCtx.beginPath();
    for (let i = 0; i < lm.length; i++) {
      const x = sx(lm[i]), y = sy(lm[i]), r = i === 8 ? 3.4 : 2;
      trailCtx.moveTo(x + r, y);
      trailCtx.arc(x, y, r, 0, TAU);
    }
    trailCtx.fill();
  });

  // —— 主导手的食指指尖准星 + 指向射线 ——
  const lead = currentLandmarks[0];
  if (lead) {
    const ix = sx(lead[8]), iy = sy(lead[8]);
    // 指向射线：从手腕→指尖方向继续延伸（镜像后的方向）
    const wx = sx(lead[0]), wy = sy(lead[0]);
    let dx = ix - wx, dy = iy - wy;
    const len = Math.hypot(dx, dy) || 1;
    dx /= len; dy /= len;
    const rayLen = 120;
    const ex = ix + dx * rayLen, ey = iy + dy * rayLen;
    const grad = trailCtx.createLinearGradient(ix, iy, ex, ey);
    grad.addColorStop(0, isPoint ? "rgba(150,240,205,0.55)" : "rgba(196,224,255,0.28)");
    grad.addColorStop(1, "rgba(196,224,255,0)");
    trailCtx.strokeStyle = grad;
    trailCtx.lineWidth = isPoint ? 2.4 : 1.4;
    trailCtx.setLineDash([7, 7]);
    trailCtx.beginPath();
    trailCtx.moveTo(ix, iy);
    trailCtx.lineTo(ex, ey);
    trailCtx.stroke();
    trailCtx.setLineDash([]);

    // 准星呼吸圆环
    const pulse = 0.5 + 0.5 * Math.sin(now() / 240);
    const baseR = isPoint ? 20 : 15;
    const ringColor = isPoint ? "rgba(150,255,215," : "rgba(255,226,170,";
    trailCtx.strokeStyle = ringColor + (0.45 + pulse * 0.4) + ")";
    trailCtx.lineWidth = 2;
    trailCtx.beginPath();
    trailCtx.arc(ix, iy, baseR + pulse * 4, 0, TAU);
    trailCtx.stroke();
    // 十字刻度：四条短线合成一条路径一次 stroke
    trailCtx.strokeStyle = ringColor + "0.8)";
    trailCtx.lineWidth = 1.6;
    trailCtx.beginPath();
    trailCtx.moveTo(ix - baseR - 9, iy); trailCtx.lineTo(ix - baseR + 1, iy);
    trailCtx.moveTo(ix + baseR - 1, iy); trailCtx.lineTo(ix + baseR + 9, iy);
    trailCtx.moveTo(ix, iy - baseR - 9); trailCtx.lineTo(ix, iy - baseR + 1);
    trailCtx.moveTo(ix, iy + baseR - 1); trailCtx.lineTo(ix, iy + baseR + 9);
    trailCtx.stroke();
    // 中心光点
    const cg = trailCtx.createRadialGradient(ix, iy, 0, ix, iy, 10);
    cg.addColorStop(0, isPoint ? "rgba(210,255,235,0.95)" : "rgba(255,240,205,0.9)");
    cg.addColorStop(1, "rgba(255,255,255,0)");
    trailCtx.fillStyle = cg;
    trailCtx.beginPath();
    trailCtx.arc(ix, iy, 10, 0, TAU);
    trailCtx.fill();
  }
}

/* ============================================================
   五、UI 状态更新
   ============================================================ */
const HUD_LABELS = {
  idle: ["等待手势", "张开手掌，让树在光里舒展", 0.15],
  fist: ["握拳 · 聚合", "星光收拢，化作一棵圣诞树", 1],    // 进度条在 fist/open 下按 openness 实时计算
  open: ["张开 · 绽放", "双手开合，缩放并扩散这棵树", 1],
  pinch: ["捏合 · 悬浮", "星光悬停散开，看着这棵树", 0.9],
  spin: ["旋掌 · 转动", "顺 / 逆时针转动手掌，让树旋转", 0.7],
  point: ["指尖 · 牵引", "食指牵引星光，让光随笔尖流动", 1],
  ok: ["OK · 祝福", "星光汇聚，拼成「赵子言圣诞快乐」", 1],
  victory: ["比 V · 换配色", "切换圣诞树配色：冰蓝 / 翡翠 / 极光 / 红金 / 冰白", 1],
};
const HUD_FALLBACK = ["等待手势", "", 0.2];
let dockItems = null;
let hudLastMode = null;
let hudLastHands = -1;
let hudLastPresent = null;
let hudLastMeter = -1;

function updateHUD() {
  const mode = gesture.mode;
  const liveMeter = mode === "fist" || mode === "open";
  // 标题/副标题/常亮进度条只在模式切换时写 DOM；dock 高亮同理
  if (mode !== hudLastMode) {
    hudLastMode = mode;
    const label = HUD_LABELS[mode] || HUD_FALLBACK;
    els.gestureTitle.textContent = label[0];
    els.gestureSub.textContent = label[1];
    if (!liveMeter) {
      const v = clamp(label[2], 0.08, 1);
      hudLastMeter = v;
      els.gestureMeter.style.transform = `scaleX(${v})`;
    }
    if (!dockItems) dockItems = [...els.gestureDock.querySelectorAll(".gesture-item")];
    for (const item of dockItems) item.classList.toggle("is-active", item.dataset.gesture === mode);
  }
  if (liveMeter) {
    // 进度条变化很小时不写 DOM，减少每帧样式重算
    const v = clamp(mode === "fist" ? 1 - gesture.openness : gesture.openness, 0.08, 1);
    if (Math.abs(v - hudLastMeter) > 0.004) {
      hudLastMeter = v;
      els.gestureMeter.style.transform = `scaleX(${v.toFixed(3)})`;
    }
  }
  if (gesture.handCount !== hudLastHands) {
    hudLastHands = gesture.handCount;
    els.handCount.textContent = gesture.handCount + " / 2";
  }
  if (gesture.handPresent !== hudLastPresent) {
    hudLastPresent = gesture.handPresent;
    els.cameraPanel.classList.toggle("is-tracking", gesture.handPresent);
    els.videoPlaceholder.style.opacity = gesture.handPresent ? "0" : "1";
  }
}

/* ============================================================
   六、照片查看器常量
   ============================================================ */
const VIEWER_SHOW_MS = 3000;   // 大图展示多久后自动关闭

/* ============================================================
   六·五、OK 手势 —— 所有粒子聚成「赵子言」
   ============================================================ */
/** 触发名字成形：保持 OK 手势则一直显示；放下手势后至少再停留 NAME_HOLD_MS 才散去 */
function showNameFormation() {
  gesture.nameActive = true;
  nameHoldUntil = now() + NAME_HOLD_MS;
}
function updateNameFormation() {
  if (gesture.nameActive && !gesture.ok && now() >= nameHoldUntil) gesture.nameActive = false;
}

let lastOkPulse = 0;
function watchOkPulse() {
  if (gesture.okPulse !== lastOkPulse) {
    lastOkPulse = gesture.okPulse;
    showNameFormation();
  }
  updateNameFormation();
}

// 调试句柄：演示/无摄像头时可在控制台调用 __okDebug() 预览粒子拼名字效果，__okDebug(false) 收起
window.__okDebug = (show = true) => {
  if (!show) { gesture.nameActive = false; return; }
  gesture.okPulse++;
  watchOkPulse();
};
// 调试句柄：演示/无摄像头时触发一次换配色（等同比 V）
window.__paletteDebug = () => { gesture.victoryPulse++; };

/* ============================================================
   七、大图查看器（每张照片不同的过渡动效）
   ============================================================ */
const VIEWER_ENTRANCES = [
  (el) => el.animate([
    { opacity: 0, transform: "translateY(60px) scale(0.6) rotate(-8deg)", filter: "blur(14px)" },
    { opacity: 1, transform: "translateY(0) scale(1) rotate(0)", filter: "blur(0)" },
  ], { duration: 900, easing: "cubic-bezier(0.16,1,0.3,1)", fill: "forwards" }),
  (el) => el.animate([
    { opacity: 0, transform: "perspective(1200px) rotateY(90deg) scale(0.8)" },
    { opacity: 1, transform: "perspective(1200px) rotateY(0) scale(1)" },
  ], { duration: 950, easing: "cubic-bezier(0.22,1,0.36,1)", fill: "forwards" }),
  (el) => el.animate([
    { opacity: 0, transform: "scale(0.2) rotate(180deg)", filter: "blur(8px)" },
    { opacity: 1, transform: "scale(1) rotate(0)", filter: "blur(0)" },
  ], { duration: 1000, easing: "cubic-bezier(0.34,1.56,0.64,1)", fill: "forwards" }),
  (el) => el.animate([
    { opacity: 0, transform: "translateX(-120px) rotate(-12deg)" },
    { opacity: 1, transform: "translateX(0) rotate(0)" },
  ], { duration: 850, easing: "cubic-bezier(0.16,1,0.3,1)", fill: "forwards" }),
  (el) => el.animate([
    { opacity: 0, transform: "translateY(-70px) scale(1.25)", filter: "blur(10px)" },
    { opacity: 1, transform: "translateY(0) scale(1)", filter: "blur(0)" },
  ], { duration: 880, easing: "cubic-bezier(0.16,1,0.3,1)", fill: "forwards" }),
  (el) => el.animate([
    { opacity: 0, transform: "perspective(1200px) rotateX(-85deg) scale(0.7)" },
    { opacity: 1, transform: "perspective(1200px) rotateX(0) scale(1)" },
  ], { duration: 980, easing: "cubic-bezier(0.22,1,0.36,1)", fill: "forwards" }),
];

function openViewer(rec) {
  if (!rec) return;
  if (viewerState.open && viewerState.id === rec.id) return;
  closeViewer(true);

  els.viewerImage.src = rec.src;
  els.viewerTitle.textContent = rec.caption || "圣诞回忆";
  els.viewerDesc.textContent = "有些光，只想与你一起收藏。";
  els.viewer.classList.add("is-open");
  root.classList.add("viewer-open");

  const style = rec.id % VIEWER_ENTRANCES.length;
  viewerState.closeAnim?.cancel?.();
  viewerState = { open: true, id: rec.id, anim: null, capAnim: null, closeAnim: null };
  viewerState.anim = VIEWER_ENTRANCES[style](els.viewerCard);
  viewerState.capAnim = els.viewerCard.parentElement.querySelector(".photo-viewer__caption").animate([
    { opacity: 0, transform: "translateY(16px)" },
    { opacity: 1, transform: "translateY(0)" },
  ], { duration: 800, delay: 260, easing: "cubic-bezier(0.16,1,0.3,1)", fill: "forwards" });

  highlightPhoto(rec.id, true);

  // 展示后自动关闭，无需手动点
  clearTimeout(viewerAutoCloseTimer);
  viewerAutoCloseTimer = setTimeout(() => {
    if (viewerState.open && viewerState.id === rec.id) closeViewer();
  }, VIEWER_SHOW_MS);
}

function closeViewer(silent = false) {
  clearTimeout(viewerAutoCloseTimer);
  if (viewerState.open && !silent) {
    viewerState.closeAnim = els.viewerCard.animate([
      { opacity: 1, transform: "scale(1)" },
      { opacity: 0, transform: "scale(0.86)", filter: "blur(6px)" },
    ], { duration: 420, easing: "cubic-bezier(0.4,0,1,1)", fill: "forwards" });
  }
  viewerState.anim?.cancel?.();
  viewerState.capAnim?.cancel?.();
  els.viewerCard.style.opacity = "";
  els.viewerCard.style.transform = "";
  if (viewerState.id !== null) highlightPhoto(viewerState.id, false);
  const keepCloseAnim = viewerState.closeAnim;
  viewerState = { open: false, id: null, anim: null, capAnim: null, closeAnim: keepCloseAnim };
  els.viewer.classList.remove("is-open");
  root.classList.remove("viewer-open");
}

// 手动关闭入口（键盘/无障碍），展示后也会自动关闭
els.viewerClose.addEventListener("click", () => closeViewer());
els.viewer.querySelector(".photo-viewer__backdrop").addEventListener("click", () => closeViewer());

/* ============================================================
   八、回忆面板（照片墙）
   ============================================================ */
function renderMemory() {
  els.memoryList.innerHTML = "";
  photos.forEach((rec, i) => {
    const card = document.createElement("div");
    card.className = "memory-card";
    card.tabIndex = 0;

    const img = document.createElement("img");
    img.src = rec.src;
    img.alt = rec.caption;
    card.appendChild(img);

    const idx = document.createElement("span");
    idx.className = "memory-card__index";
    idx.textContent = String(i + 1).padStart(2, "0");
    card.appendChild(idx);

    const title = document.createElement("span");
    title.className = "memory-card__title";
    title.textContent = rec.caption;
    card.appendChild(title);

    const del = document.createElement("button");
    del.className = "memory-card__remove";
    del.setAttribute("aria-label", "删除照片");
    del.textContent = "×";
    del.addEventListener("click", (e) => { e.stopPropagation(); removePhoto(rec.id); });
    card.appendChild(del);

    const open = () => { closeMemory(); openViewer(rec); };
    card.addEventListener("click", open);
    card.addEventListener("keydown", (e) => { if (e.key === "Enter") open(); });
    els.memoryList.appendChild(card);
  });
  els.memoryCount.textContent = String(photos.length).padStart(2, "0");
}
bus.on("photo:added", renderMemory);
bus.on("photo:removed", renderMemory);
renderMemory();

function openMemory() {
  els.memoryPanel.classList.add("is-open");
  els.memoryScrim.classList.add("is-open");
  root.classList.add("panel-open");
}
function closeMemory() {
  els.memoryPanel.classList.remove("is-open");
  els.memoryScrim.classList.remove("is-open");
  root.classList.remove("panel-open");
}
els.memoryBtn.addEventListener("click", openMemory);
els.memoryClose.addEventListener("click", closeMemory);
els.memoryScrim.addEventListener("click", closeMemory);

/** 批量添加图片文件 */
function addFiles(files) {
  let n = 0;
  for (const f of files) {
    if (!f.type.startsWith("image/")) continue;
    const reader = new FileReader();
    reader.onload = (e) => {
      addPhoto(e.target.result, f.name.replace(/\.[^.]+$/, ""));
      n++;
      if (n === 1) showToast("回忆已落在树上 ✦");
    };
    reader.readAsDataURL(f);
  }
  if (![...files].some(f => f.type.startsWith("image/"))) showToast("请选择图片文件");
}

els.dropzone.addEventListener("click", () => els.fileInput.click());
els.fileInput.addEventListener("change", (e) => { addFiles(e.target.files); e.target.value = ""; });
["dragenter", "dragover"].forEach(ev => els.dropzone.addEventListener(ev, (e) => {
  e.preventDefault(); els.dropzone.classList.add("is-dragging");
}));
["dragleave", "drop"].forEach(ev => els.dropzone.addEventListener(ev, (e) => {
  e.preventDefault(); els.dropzone.classList.remove("is-dragging");
}));
els.dropzone.addEventListener("drop", (e) => addFiles(e.dataTransfer.files));

/** 通过“文档”批量插入：每行一个图片链接 / data:image / 本地图片路径 */
els.textAdd.addEventListener("click", () => {
  const text = els.textInput.value.trim();
  if (!text) { showToast("先粘贴图片链接或路径"); return; }
  const tokens = text.split(/[\s,，、;；]+/).filter(Boolean);
  const valid = tokens.filter(t =>
    /^https?:\/\//i.test(t) || /^data:image\//i.test(t) || /\.(png|jpe?g|gif|webp|avif)(\?.*)?$/i.test(t)
  );
  if (!valid.length) { showToast("没识别到图片链接，请检查格式"); return; }
  valid.forEach((url, i) => {
    const name = decodeURIComponent(url.split("/").pop() || "").replace(/\?.*/, "").replace(/\.[^.]+$/, "") || `回忆 ${i + 1}`;
    addPhoto(url, name.slice(0, 12));
  });
  els.textInput.value = "";
  showToast(`已从文档插入 ${valid.length} 张照片 ✦`);
});

/* ============================================================
   九、开场 / 摄像头 / 全屏
   ============================================================ */
function hideIntro() { els.intro.classList.add("is-leaving"); }

// 自动把项目根目录里的图片挂到树上（服务器 /api/photos 扫描）。
// 只加载一次；用 url 去重，避免和用户通过面板上传的同名图重复。
let localPhotosLoaded = false;
async function loadLocalPhotos() {
  if (localPhotosLoaded) return;
  localPhotosLoaded = true;
  try {
    const res = await fetch("./api/photos");
    if (!res.ok) return;
    const data = await res.json();
    const list = Array.isArray(data.photos) ? data.photos : [];
    if (!list.length) return;
    const existing = new Set(photos.map(p => p.src));
    let added = 0;
    for (const item of list) {
      if (!item.url || existing.has(item.url)) continue;
      const caption = item.name || `回忆 ${String(added + 1).padStart(2, "0")}`;
      addPhoto(item.url, caption);
      existing.add(item.url);
      added++;
    }
    if (added) setTimeout(() => showToast(`已把 ${added} 张照片挂上树 ✦`, 2600), 500);
  } catch (e) {
    console.warn("本地照片加载失败", e);
  }
}

/* ---- 首次进入引导卡：让新用户一眼学会核心手势 + 找到净屏观赏入口 ---- */
const WELCOME_SEEN_KEY = "xmas-welcome-seen-v1";
let welcomeTimer = null;
function showWelcomeOnce() {
  let seen = false;
  try { seen = localStorage.getItem(WELCOME_SEEN_KEY) === "1"; } catch (e) { /* 忽略 */ }
  if (seen || !els.welcomeCard) return;
  // 延时展示与 14 秒自动收起都登记在 welcomeTimer 上，dismissWelcome 可一并取消，
  // 避免「刚进净屏就被标记已看过、退出后又冒出来」的竞态
  welcomeTimer = setTimeout(() => {
    els.welcomeCard.classList.add("is-visible");
    welcomeTimer = setTimeout(dismissWelcome, 14000);
  }, 1400);
}
function dismissWelcome() {
  if (welcomeTimer) { clearTimeout(welcomeTimer); welcomeTimer = null; }
  if (!els.welcomeCard) return;
  els.welcomeCard.classList.remove("is-visible");
  try { localStorage.setItem(WELCOME_SEEN_KEY, "1"); } catch (e) { /* 忽略 */ }
}
if (els.welcomeClose) els.welcomeClose.addEventListener("click", dismissWelcome);

function enterExperience(withCamera) {
  hideIntro();
  bootScene();
  loadLocalPhotos();          // 根目录图片自动上树（无需手动删默认图/上传）
  root.classList.toggle("is-live", withCamera);
  els.cameraPanel.classList.toggle("is-visible", withCamera);
  els.cameraPanel.classList.toggle("is-collapsed", !withCamera);
  setTimeout(() => { els.intro.style.display = "none"; }, 1000);
  showWelcomeOnce();
  experienceEntered = true;
  tryPlayBgm();               // 无摄像头漫游时仍在点击手势内，可直接起播
}

let cameraStarting = false;   // 防连点重入：等待模型/授权期间重复点击只生效一次
async function startCamera() {
  if (stream) { enterExperience(true); startLoop(); return; }
  if (cameraStarting) return;
  cameraStarting = true;
  try {
    // 模型未就绪时先等待，而不是静默无响应
    if (!handLandmarker) {
      els.startLabel.textContent = "模型加载中…";
      setStatus("手势模型加载中，请稍候…");
      const ok = await modelReady;
      if (!ok || !handLandmarker) {
        showToast("手势模型加载失败，请刷新页面重试", 4500);
        return;
      }
    }

    els.startLabel.textContent = "正在开启…";
    let s;
    try {
      s = await navigator.mediaDevices.getUserMedia({
        // 请求 720p：手在画面里占的像素更多，小手的 21 个关键点更稳（摄像头不支持时浏览器自动降级）
        video: { facingMode: "user", width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 } },
        audio: false,
      });
      stream = s;
      els.webcam.srcObject = s;
      await els.webcam.play();
    } catch (e) {
      // 失败时释放已拿到的摄像头轨道并清空 stream，否则下次点击会误入「已开启」分支
      console.error(e);
      s?.getTracks().forEach(t => t.stop());
      stream = null;
      els.webcam.srcObject = null;
      els.webcam.classList.remove("is-playing");
      showToast("摄像头开启失败：" + (e.message || e.name), 4200);
      return;
    }
    els.overlay.width = els.webcam.videoWidth || 1280;
    els.overlay.height = els.webcam.videoHeight || 720;
    els.webcam.classList.add("is-playing");
    lastVideoTime = -1;
    enterExperience(true);
    startLoop();
    showToast("摄像头已开启 · 试试握拳与张开 ✦", 3600);
  } finally {
    cameraStarting = false;
    els.startLabel.textContent = "开启摄像头";
  }
}

// 点击时立即尝试起播背景音乐（在用户手势内，不会被自动播放策略拦截）
els.startCamera.addEventListener("click", () => { tryPlayBgm(); startCamera(); });
els.startDemo.addEventListener("click", () => {
  enterExperience(false);
  showToast("漫游模式 · 拖拽旋转，滚轮缩放，也可上传照片", 4200);
});

els.cameraToggle.addEventListener("click", () => {
  if (stream) {
    els.cameraPanel.classList.toggle("is-visible");
  } else {
    tryPlayBgm();
    setStatus(handLandmarker ? "点击开启摄像头" : "手势模型加载中…", handLandmarker ? "ready" : "");
    startCamera();
  }
});
els.cameraClose.addEventListener("click", () => els.cameraPanel.classList.remove("is-visible"));

// 手势训练师：初始化面板 + 顶栏入口
initTrainer();
$("trainer-btn").addEventListener("click", showTrainer);

// 净屏观赏：顶栏按钮 + 右上角退出按钮（看得见的入口，不必记快捷键）
function enterCinema() {
  dismissWelcome();           // 主动进净屏即视为已了解引导，收起并记住
  setPreviewMode(true);
  showToast("净屏观赏 · 树仍随手而动，点右上「退出观赏」返回", 2400);
}
function exitCinema() {
  setPreviewMode(false);
  showToast("已退出净屏观赏", 1400);
}
els.cinemaBtn.addEventListener("click", () => {
  if (learnConfig.previewMode) exitCinema(); else enterCinema();
});
els.cinemaExit.addEventListener("click", exitCinema);

els.fullscreen.addEventListener("click", async () => {
  try {
    if (!document.fullscreenElement) await document.documentElement.requestFullscreen();
    else await document.exitFullscreen();
  } catch (e) { showToast("全屏切换失败"); }
});
document.addEventListener("fullscreenchange", () => {
  root.classList.toggle("is-fullscreen", !!document.fullscreenElement);
});

/* ============================================================
   十、检测循环
   ============================================================ */
function processVideoFrame(t) {
  if (!stream || !handLandmarker || els.webcam.readyState < 2) return;
  if (els.webcam.currentTime === lastVideoTime) return;
  lastVideoTime = els.webcam.currentTime;

  let results;
  try {
    results = handLandmarker.detectForVideo(els.webcam, t);
  } catch (e) {
    console.error("detectForVideo", e);
    return;
  }

  const landmarks = updateGesture(results);

  // —— 机器学习识别：对主导手提取特征 → 预测 → 可选接管 ——
  const learnLm = currentLandmarks[leadHandIdx] || currentLandmarks[0];
  recognize(learnLm || null);
  applyTakeover();

  // 摄像头小窗收起时骨架画布不可见，跳过绘制省下主线程时间
  if (els.cameraPanel.classList.contains("is-visible")) drawOverlay(landmarks);
  drawTrail();
  updateHUD();
  watchOkPulse();
  updateTrainer(t);
}

function startLoop() {
  if (loopRunning) return;
  loopRunning = true;
  const video = els.webcam;

  if (typeof video.requestVideoFrameCallback === "function") {
    // 相机出新帧时立即识别（而不用 rAF 轮询检测新帧），少等最多一帧，手势响应更快
    const onVideoFrame = (now) => {
      video.requestVideoFrameCallback(onVideoFrame);
      processVideoFrame(now);
    };
    video.requestVideoFrameCallback(onVideoFrame);
  } else {
    const frame = (t) => {
      requestAnimationFrame(frame);
      processVideoFrame(t);
    };
    requestAnimationFrame(frame);
  }
}

// 无摄像头时也保持轨迹画布干净
requestAnimationFrame(function idleDraw() {
  if (!loopRunning) drawTrail();
  requestAnimationFrame(idleDraw);
});

// 键盘快捷：Esc 关闭大图 / 面板
document.addEventListener("keydown", (e) => {
  if (e.key !== "Escape") return;
  if (els.dedicationEditor.classList.contains("is-open")) closeDedicationEditor();
  else if (viewerState.open) closeViewer();
  else if (els.memoryPanel.classList.contains("is-open")) closeMemory();
  else if (learnConfig.previewMode) exitCinema();
});

console.log("✅ 全部交互已绑定");
