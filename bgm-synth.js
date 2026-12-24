// ============================================================
// bgm-synth.js — 内置背景音乐（Web Audio API 实时合成）
// 不依赖任何音频文件，离线可用：
//   · Jingle Bells / Silent Night：19 世纪公版圣诞颂歌（传统旋律）
//   · 初雪：原创八音盒小曲
// 音色为柔和的八音盒铃音 + 低音铺底，播放完一首自动接下一首。
// ============================================================

const NOTE_INDEX = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };

/** "C4" / "F#5" → MIDI 音高（C4 = 60） */
function noteToMidi(name) {
  const m = /^([A-G])(#|b)?(-?\d)$/.exec(name);
  if (!m) return null;
  const octave = parseInt(m[3], 10);
  const semitone = NOTE_INDEX[m[1]] + (m[2] === "#" ? 1 : m[2] === "b" ? -1 : 0);
  return (octave + 1) * 12 + semitone;
}

/** 各和弦的铺底音（三和弦，位于 C3–E4 区间）与低音 */
const CHORDS = {
  C:  { pad: [48, 52, 55], bass: 36 },
  D:  { pad: [50, 54, 57], bass: 38 },
  E:  { pad: [52, 56, 59], bass: 40 },
  F:  { pad: [53, 57, 60], bass: 41 },
  G:  { pad: [55, 59, 62], bass: 43 },
  A:  { pad: [57, 61, 64], bass: 45 },
  Am: { pad: [57, 60, 64], bass: 45 },
  Dm: { pad: [50, 53, 57], bass: 38 },
  Em: { pad: [52, 55, 59], bass: 40 },
};

/**
 * 曲目定义
 * - melody：音符以空格分隔，"音名:拍数"；R 表示休止
 * - chords：每小节一个和弦名（与 melody 的小节对齐）
 * - beatsPerBar：每小节拍数
 */
const TRACKS = [
  {
    name: "铃儿响叮当",
    subtitle: "Jingle Bells",
    bpm: 126,
    beatsPerBar: 4,
    chords: [
      "C", "C", "C", "C",
      "F", "C", "G", "G",
      "C", "C", "C", "C",
      "F", "C", "G", "C",
    ],
    melody: [
      "E5:1 E5:1 E5:2",
      "E5:1 E5:1 E5:2",
      "E5:1 G5:1 C5:1 D5:1",
      "E5:3 R:1",
      "F5:1 F5:1 F5:2",
      "F5:1 E5:1 E5:2",
      "E5:1 D5:1 D5:1 E5:1",
      "D5:2 G5:2",
      "E5:1 E5:1 E5:2",
      "E5:1 E5:1 E5:2",
      "E5:1 G5:1 C5:1 D5:1",
      "E5:3 R:1",
      "F5:1 F5:1 F5:2",
      "F5:1 E5:1 E5:2",
      "G5:1 G5:1 F5:1 D5:1",
      "C5:3 R:1",
    ].join(" "),
  },
  {
    name: "平安夜",
    subtitle: "Silent Night",
    bpm: 78,
    beatsPerBar: 3,
    chords: [
      "C", "C", "C", "C",
      "G", "G", "C", "C",
      "F", "F", "C", "C",
      "F", "F", "C", "C",
      "G", "G", "C", "C",
    ],
    melody: [
      "G4:1.5 A4:0.5 G4:1",
      "E4:3",
      "G4:1.5 A4:0.5 G4:1",
      "E4:3",
      "D5:2 D5:1",
      "B4:3",
      "C5:2 C5:1",
      "G4:3",
      "A4:2 A4:1",
      "C5:1.5 B4:0.5 A4:1",
      "G4:1.5 A4:0.5 G4:1",
      "E4:3",
      "A4:2 A4:1",
      "C5:1.5 B4:0.5 A4:1",
      "G4:1.5 A4:0.5 G4:1",
      "E4:3",
      "D5:2 D5:1",
      "F5:1.5 D5:0.5 B4:1",
      "C5:2 C5:1",
      "C5:3",
    ].join(" "),
  },
  {
    name: "初雪",
    subtitle: "原创八音盒小曲",
    bpm: 96,
    beatsPerBar: 3,
    chords: [
      "C", "C", "G", "G",
      "Am", "G", "C", "C",
      "C", "F", "G", "G",
      "C", "Dm", "G", "C",
    ],
    melody: [
      "E5:2 G5:1",
      "C5:2 E5:1",
      "D5:1.5 E5:0.5 D5:1",
      "B4:2 G4:1",
      "A4:1 C5:1 E5:1",
      "D5:2 B4:1",
      "C5:1.5 D5:0.5 E5:1",
      "C5:3",
      "E5:2 G5:1",
      "A5:2 G5:1",
      "F5:1.5 E5:0.5 D5:1",
      "G5:2 D5:1",
      "E5:1 C5:1 G4:1",
      "A4:1 D5:1 F5:1",
      "E5:1.5 D5:0.5 C5:1",
      "C5:3",
    ].join(" "),
  },
];

/** 把曲目编译成按拍排序的事件表（旋律音符 + 每小节低音/和弦铺底） */
function compileTrack(track) {
  const events = [];
  let beat = 0;
  for (const token of track.melody.trim().split(/\s+/)) {
    const [name, d] = token.split(":");
    const dur = parseFloat(d);
    if (name !== "R") {
      const midi = noteToMidi(name);
      if (midi != null) events.push({ type: "mel", beat, dur, midi });
    }
    beat += dur;
  }
  const totalBeats = beat;
  const bars = Math.ceil(totalBeats / track.beatsPerBar);
  for (let i = 0; i < bars; i++) {
    const name = track.chords[i % track.chords.length] || "C";
    const chord = CHORDS[name] || CHORDS.C;
    const start = i * track.beatsPerBar;
    events.push({ type: "bass", beat: start, dur: track.beatsPerBar, midi: chord.bass });
    events.push({ type: "pad", beat: start, dur: track.beatsPerBar, midis: chord.pad });
  }
  events.sort((a, b) => a.beat - b.beat);
  return { events, totalBeats };
}

const COMPILED = TRACKS.map(compileTrack);

const freqOf = (midi) => 440 * Math.pow(2, (midi - 69) / 12);

/** 八音盒式铃音：几个正弦泛音 + 快速起音 + 指数衰减 */
function playBell(ctx, dest, midi, t, durSec, level) {
  const f = freqOf(midi);
  const attack = 0.006;
  const hold = Math.max(0.08, Math.min(durSec * 0.85, 1.6));
  const release = 1.3;
  const end = t + attack + hold + release;

  const env = ctx.createGain();
  env.connect(dest);
  env.gain.setValueAtTime(0.0001, t);
  env.gain.linearRampToValueAtTime(level, t + attack);
  env.gain.exponentialRampToValueAtTime(level * 0.38, t + attack + hold);
  env.gain.exponentialRampToValueAtTime(0.0001, end);

  for (const [mult, amp, type] of [[1, 1, "triangle"], [2, 0.26, "sine"], [3, 0.07, "sine"], [4.02, 0.025, "sine"]]) {
    const osc = ctx.createOscillator();
    osc.type = type;
    osc.frequency.value = f * mult;
    const g = ctx.createGain();
    g.gain.value = amp;
    osc.connect(g).connect(env);
    osc.start(t);
    osc.stop(end + 0.05);
  }
}

/** 柔和的和弦铺底（正弦，慢起慢收） */
function playPad(ctx, dest, midis, t, durSec, level) {
  const attack = 0.25;
  const release = 0.45;
  for (const midi of midis) {
    const osc = ctx.createOscillator();
    osc.type = "sine";
    osc.frequency.value = freqOf(midi);
    const env = ctx.createGain();
    env.gain.setValueAtTime(0.0001, t);
    env.gain.linearRampToValueAtTime(level, t + attack);
    env.gain.setValueAtTime(level, Math.max(t + attack, t + durSec - release));
    env.gain.linearRampToValueAtTime(0.0001, t + durSec + release);
    osc.connect(env).connect(dest);
    osc.start(t);
    osc.stop(t + durSec + release + 0.05);
  }
}

/** 低音根音（三角波，轻） */
function playBass(ctx, dest, midi, t, durSec, level) {
  const osc = ctx.createOscillator();
  osc.type = "triangle";
  osc.frequency.value = freqOf(midi);
  const env = ctx.createGain();
  env.gain.setValueAtTime(0.0001, t);
  env.gain.linearRampToValueAtTime(level, t + 0.03);
  env.gain.exponentialRampToValueAtTime(level * 0.4, t + Math.min(durSec * 0.8, 1.4));
  env.gain.exponentialRampToValueAtTime(0.0001, t + Math.min(durSec, 2.2) + 0.4);
  osc.connect(env).connect(dest);
  osc.start(t);
  osc.stop(t + Math.min(durSec, 2.2) + 0.5);
}

export class BuiltinBgm {
  constructor() {
    this.ctx = null;
    this.master = null;
    this.playing = false;
    this.trackIndex = 0;
    this.timer = 0;
    this.onTrack = null;      // 换曲回调 (index, track)
    this._track = null;
    this._compiled = null;
    this._spb = 0;
    this._trackStart = 0;
    this._trackEnd = 0;
    this._evIdx = 0;
    this._unlockBound = false;
  }

  get supported() {
    return typeof window !== "undefined" && !!(window.AudioContext || window.webkitAudioContext);
  }

  get trackName() {
    return TRACKS[this.trackIndex]?.name || "";
  }

  _ensure() {
    if (this.ctx) return this.ctx;
    const AC = window.AudioContext || window.webkitAudioContext;
    this.ctx = new AC();
    this.master = this.ctx.createGain();
    this.master.gain.value = 0;
    this.master.connect(this.ctx.destination);
    return this.ctx;
  }

  /** 自动播放策略可能让 AudioContext 处于 suspended：下次用户交互时尝试恢复 */
  _bindUnlock() {
    if (this._unlockBound) return;
    this._unlockBound = true;
    const unlock = () => {
      if (this.ctx && this.playing && this.ctx.state !== "running") {
        this.ctx.resume().catch(() => {});
      }
    };
    window.addEventListener("pointerdown", unlock, true);
    window.addEventListener("keydown", unlock, true);
  }

  async start() {
    if (!this.supported) return false;
    const ctx = this._ensure();
    this._bindUnlock();
    // 不 await resume：自动播放被拦截时 context 会保持 suspended，
    // 先照常排程，用户第一次点击/按键时由 _bindUnlock 恢复即可出声
    if (ctx.state !== "running") {
      try { ctx.resume().catch(() => {}); } catch (e) { /* 等待下次手势解锁 */ }
    }
    if (this.playing) return true;
    this.playing = true;

    const now = ctx.currentTime;
    this.master.gain.cancelScheduledValues(now);
    this.master.gain.setValueAtTime(this.master.gain.value, now);
    this.master.gain.linearRampToValueAtTime(1, now + 1.2);

    this._beginTrack(this.trackIndex, now + 0.08);
    this.timer = setInterval(() => this._tick(), 60);
    return true;
  }

  stop() {
    if (!this.playing) return;
    this.playing = false;
    clearInterval(this.timer);
    this.timer = 0;
    if (!this.ctx) return;
    const ctx = this.ctx, now = ctx.currentTime;
    this.master.gain.cancelScheduledValues(now);
    this.master.gain.setValueAtTime(this.master.gain.value, now);
    this.master.gain.linearRampToValueAtTime(0, now + 0.5);
    this._track = null;
  }

  _beginTrack(index, startTime) {
    this.trackIndex = index;
    this._track = TRACKS[index];
    this._compiled = COMPILED[index];
    this._spb = 60 / this._track.bpm;
    this._trackStart = startTime;
    this._trackEnd = startTime + this._compiled.totalBeats * this._spb + 1.4; // 曲间留 1.4 秒
    this._evIdx = 0;
    if (typeof this.onTrack === "function") this.onTrack(index, this._track);
  }

  _schedule(ev, time) {
    const ctx = this.ctx, dest = this.master, spb = this._spb;
    if (ev.type === "mel") {
      playBell(ctx, dest, ev.midi, time, ev.dur * spb, 0.22);
    } else if (ev.type === "bass") {
      playBass(ctx, dest, ev.midi, time, ev.dur * spb, 0.09);
    } else if (ev.type === "pad") {
      playPad(ctx, dest, ev.midis, time, ev.dur * spb, 0.022);
    }
  }

  _tick() {
    const ctx = this.ctx;
    if (!ctx || !this.playing) return;
    const horizon = ctx.currentTime + 0.32;
    // 一次可能排多首（切歌时 _trackStart 在未来），循环直到排满 lookahead 窗口
    for (let guard = 0; guard < 8; guard++) {
      if (this._evIdx >= this._compiled.events.length) {
        if (this._trackEnd > horizon) break;
        this._beginTrack((this.trackIndex + 1) % TRACKS.length, this._trackEnd);
        continue;
      }
      const ev = this._compiled.events[this._evIdx];
      const t = this._trackStart + ev.beat * this._spb;
      if (t >= horizon) break;
      if (t >= ctx.currentTime - 0.05) this._schedule(ev, Math.max(t, ctx.currentTime + 0.01));
      this._evIdx++;
    }
  }

  /** 调试用状态 */
  debug() {
    return {
      supported: this.supported,
      playing: this.playing,
      track: this.trackName,
      ctxState: this.ctx ? this.ctx.state : "none",
    };
  }
}

export const BUILTIN_TRACK_NAMES = TRACKS.map(t => `${t.name}（${t.subtitle}）`);
