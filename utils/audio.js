/**
 * audio.js — 音效模块（微信小程序版）
 *
 * 双轨适配：
 * 1. 模拟器：优先使用 Web Audio API（AudioContext）实时合成
 * 2. 真机：使用 wx.createInnerAudioContext() 播放预生成的 WAV 文件
 * 3. WAV 文件通过 wx.FileSystemManager 写入用户临时目录
 */

'use strict';

/* ═══════════════════════════════════════════
   音频类型检测
═══════════════════════════════════════════ */
let _audioType = 'none'; // 'web' | 'wx' | 'none'
let _webCtx = null;
let _initDone = false;
let _initPromise = null;
let _muted = false;

// 音效版本号——修改音效参数后递增此版本号，强制真机重新生成 WAV 文件
const SFX_VERSION = 9;

// WAV 文件路径缓存
const _fileCache = {};

/**
 * 检测可用的音频方案
 */
function detectAudioType() {
  // 先尝试 Web Audio API（模拟器上可用）
  try {
    if (typeof AudioContext !== 'undefined') {
      _webCtx = new AudioContext();
      _audioType = 'web';
      return;
    }
    if (typeof webkitAudioContext !== 'undefined') {
      _webCtx = new webkitAudioContext();
      _audioType = 'web';
      return;
    }
  } catch (e) {
    // Web Audio API 不可用
  }

  // 检查微信 API 是否可用
  try {
    if (typeof wx !== 'undefined' && wx.createInnerAudioContext) {
      _audioType = 'wx';
      return;
    }
  } catch (e) {
    // wx API 不可用
  }

  _audioType = 'none';
}

/* ═══════════════════════════════════════════
   WAV 生成工具
═══════════════════════════════════════════ */
// 44100Hz 避免安卓系统重采样时的能量损失（系统混音器通常是 44100/48000Hz）
const SAMPLE_RATE = 22050;

/**
 * 生成 WAV 文件的 ArrayBuffer
 */
function encodeWAV(samples) {
  const dataLength = samples.length * 2;
  const buffer = new ArrayBuffer(44 + dataLength);
  const view = new DataView(buffer);

  // RIFF 头
  writeStr(view, 0, 'RIFF');
  view.setUint32(4, 36 + dataLength, true);
  writeStr(view, 8, 'WAVE');

  // fmt 子块
  writeStr(view, 12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);            // PCM
  view.setUint16(22, 1, true);            // 单声道
  view.setUint32(24, SAMPLE_RATE, true);
  view.setUint32(28, SAMPLE_RATE * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);

  // data 子块
  writeStr(view, 36, 'data');
  view.setUint32(40, dataLength, true);

  // PCM 采样数据
  let off = 44;
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(off, s < 0 ? s * 0x8000 : s * 0x7FFF, true);
    off += 2;
  }

  return buffer;
}

function writeStr(view, offset, str) {
  for (let i = 0; i < str.length; i++) {
    view.setUint8(offset + i, str.charCodeAt(i));
  }
}

/**
 * 生成音调样本
 */
function generateTone(freq, duration, type, volume, attack, decay) {
  const len = Math.floor(SAMPLE_RATE * duration);
  const samples = new Float32Array(len);
  for (let i = 0; i < len; i++) {
    const t = i / SAMPLE_RATE;
    const phase = (t * freq) % 1;
    let val;
    switch (type) {
      case 'sine': val = Math.sin(2 * Math.PI * phase); break;
      case 'triangle': val = phase < 0.5 ? 4 * phase - 1 : 3 - 4 * phase; break;
      case 'sawtooth': val = 2 * phase - 1; break;
      case 'square': val = phase < 0.5 ? 1 : -1; break;
      default: val = Math.sin(2 * Math.PI * phase);
    }
    let env = 1;
    if (t < attack) env = t / attack;
    else if (t > duration - decay) env = Math.max(0, (duration - t) / decay);
    samples[i] = val * volume * env;
  }
  // 安全淡入淡出（防 click），仅在 attack/decay 不够时兜底
  applyFadeInOut(samples, 16);
  return samples;
}

/**
 * 生成噪声样本
 */
function generateNoise(duration, volume, decay) {
  const len = Math.floor(SAMPLE_RATE * duration);
  const samples = new Float32Array(len);
  for (let i = 0; i < len; i++) {
    const t = i / len;
    samples[i] = (Math.random() * 2 - 1) * volume * Math.pow(1 - t, decay);
  }
  return samples;
}

/**
 * 混合多段样本
 */
function mixSamples(parts, totalLen) {
  const out = new Float32Array(totalLen);
  for (let p = 0; p < parts.length; p++) {
    const s = parts[p].samples;
    const off = parts[p].offset || 0;
    for (let i = 0; i < s.length && (off + i) < totalLen; i++) {
      out[off + i] += s[i];
    }
  }
  for (let i = 0; i < totalLen; i++) {
    if (out[i] > 1) out[i] = 1;
    if (out[i] < -1) out[i] = -1;
  }
  return out;
}

/* ═══════════════════════════════════════════
   音效数据生成
═══════════════════════════════════════════ */

/**
 * 生成带通滤波后的噪声样本（模拟 BiquadFilter bandpass）
 * 用多个正弦波叠加近似带通效果
 */
function generateBandpassNoise(duration, centerFreq, Q, volume, decayRate) {
  const len = Math.floor(SAMPLE_RATE * duration);
  const samples = new Float32Array(len);
  // 带通滤波近似：在 centerFreq 附近取多个频率分量叠加
  const bandwidth = centerFreq / Q;
  const freqs = [];
  const numFreqs = 5;
  for (let i = 0; i < numFreqs; i++) {
    const offset = (i - (numFreqs - 1) / 2) * (bandwidth / numFreqs);
    freqs.push(centerFreq + offset);
  }
  for (let i = 0; i < len; i++) {
    const t = i / SAMPLE_RATE;
    const env = Math.pow(1 - i / len, decayRate) * volume;
    // 基础噪声（提高幅度以增加感知响度）
    let val = (Math.random() * 2 - 1) * 0.35 * env;
    // 叠加带通频率分量（提高权重）
    for (let f = 0; f < freqs.length; f++) {
      const freqWeight = 1 - Math.abs(f - (numFreqs - 1) / 2) / ((numFreqs + 1) / 2);
      val += Math.sin(2 * Math.PI * freqs[f] * t) * freqWeight * env * 0.55;
    }
    samples[i] = val;
  }
  return samples;
}

/**
 * 给样本添加首尾淡入淡出，防止数字点击噪声（click/pop）
 * @param {Float32Array} samples
 * @param {number} fadeSamples - 淡入淡出的采样数（默认 64 ≈ 3ms@22050Hz）
 */
function applyFadeInOut(samples, fadeSamples) {
  fadeSamples = fadeSamples || 64;
  const len = samples.length;
  const fade = Math.min(fadeSamples, Math.floor(len / 4));
  for (let i = 0; i < fade; i++) {
    const t = i / fade;
    // 淡入
    samples[i] *= t;
    // 淡出
    samples[len - 1 - i] *= t;
  }
}

/**
 * 软削波（Soft Clipping）—— tanh 饱和
 * 让波形在相同峰值下拥有更高的 RMS（更多能量），听感更响
 * @param {number} x - 输入信号
 * @param {number} drive - 驱动增益（越大削波越重，推荐 2~4）
 */
function softClip(x, drive) {
  drive = drive || 3;
  return Math.tanh(x * drive) / Math.tanh(drive);
}

function generatePopSamples() {
  // 两层混合：
  // 1) 带通噪声层：volume=0.55, noise=0.15, sine=0.25（能量分散，感知响度低）
  // 2) softPop 层：短正弦脉冲 0.2（给"啵"的清晰感）
  const dur = 0.12;
  const len = Math.floor(SAMPLE_RATE * dur);

  // === 带通噪声层 ===
  const centerFreq = 800;
  const Q = 3;
  const bandwidth = centerFreq / Q;
  const numFreqs = 5;
  const freqs = [];
  for (let i = 0; i < numFreqs; i++) {
    const offset = (i - (numFreqs - 1) / 2) * (bandwidth / numFreqs);
    freqs.push(centerFreq + offset);
  }
  const noiseLayer = new Float32Array(len);
  for (let i = 0; i < len; i++) {
    const t = i / SAMPLE_RATE;
    const env = Math.pow(1 - i / len, 3) * 0.55;
    let val = (Math.random() * 2 - 1) * 0.15 * env;
    for (let f = 0; f < freqs.length; f++) {
      const freqWeight = 1 - Math.abs(f - (numFreqs - 1) / 2) / ((numFreqs + 1) / 2);
      val += Math.sin(2 * Math.PI * freqs[f] * t) * freqWeight * env * 0.25;
    }
    noiseLayer[i] = val;
  }

  // === softPop 层：800Hz 短正弦脉冲，快速起振衰减，给清晰的"啵"感 ===
  const popDur = 0.04;
  const popLen = Math.floor(SAMPLE_RATE * popDur);
  const softPop = new Float32Array(len);
  for (let i = 0; i < popLen && i < len; i++) {
    const t = i / SAMPLE_RATE;
    const env = Math.exp(-t / 0.012);  // 12ms 衰减常数
    softPop[i] = Math.sin(2 * Math.PI * 800 * t) * 0.2 * env;
  }

  // === 混合两层 ===
  const samples = new Float32Array(len);
  for (let i = 0; i < len; i++) {
    samples[i] = noiseLayer[i] + softPop[i];
  }

  applyFadeInOut(samples, 32);
  return samples;
}

function generateBombSamples() {
  const dur = 1.0;
  const totalLen = Math.floor(SAMPLE_RATE * dur);
  const samples = new Float32Array(totalLen);
  for (let i = 0; i < totalLen; i++) {
    const t = i / SAMPLE_RATE;
    const progress = t / dur;
    const freq = 80 * Math.pow(20 / 80, progress);
    const phase = (t * freq) % 1;
    let val = 2 * phase - 1;
    val = (Math.PI + 300) * val / (Math.PI + 300 * Math.abs(val));
    const env = Math.pow(1 - progress, 1.5);
    const noise = (Math.random() * 2 - 1) * 0.3 * env;
    samples[i] = (val * 0.6 + noise) * env;
  }
  applyFadeInOut(samples, 64);
  return samples;
}

function generateWinSamples() {
  const freqs = [523, 659, 784, 1047];
  const noteDur = 0.4;
  const noteGap = 0.15;
  const totalDur = noteGap * 3 + noteDur;
  const totalLen = Math.floor(SAMPLE_RATE * totalDur);
  const parts = [];
  for (let i = 0; i < freqs.length; i++) {
    const tone = generateTone(freqs[i], noteDur, 'sine', 0.35, 0.05, 0.25);
    parts.push({ samples: tone, offset: Math.floor(SAMPLE_RATE * i * noteGap) });
  }
  const mixed = mixSamples(parts, totalLen);
  applyFadeInOut(mixed, 64);
  return mixed;
}

/**
 * 生成连击音效样本——完全复刻 Web Audio webPlayCombo 的合成逻辑
 * - 正弦波 + 频率滑升（baseFreq → baseFreq*1.5，0.08s 线性 ramp）
 * - 指数衰减包络（0.2 → 0.001，0.15s）
 * - 总时长 0.18s
 */
function generateComboSamplesAtFreq(baseFreq) {
  var duration = 0.18;
  var totalLen = Math.floor(SAMPLE_RATE * duration);
  var samples = new Float32Array(totalLen);
  var rampDur = 0.08;
  var gainStart = 0.2;
  var gainEnd = 0.001;
  var gainDur = 0.15;

  var phase = 0;
  for (var i = 0; i < totalLen; i++) {
    var t = i / SAMPLE_RATE;

    // 频率：0.08s 内从 baseFreq 线性滑升到 baseFreq*1.5，之后保持
    var currentFreq = t < rampDur
      ? baseFreq + (baseFreq * 0.5) * (t / rampDur)
      : baseFreq * 1.5;

    // 累加相位（比直接 phase = 2π*f*t 更精确，避免频率跳变）
    phase += 2 * Math.PI * currentFreq / SAMPLE_RATE;

    // 增益包络：指数衰减，与 Web Audio exponentialRampToValueAtTime 一致
    // Web Audio 实现：v(t) = gainStart * (gainEnd/gainStart)^(t/gainDur)
    var env;
    if (t <= gainDur) {
      env = gainStart * Math.pow(gainEnd / gainStart, t / gainDur);
    } else {
      env = gainEnd;
    }

    samples[i] = Math.sin(phase) * env;
  }
  applyFadeInOut(samples, 32);
  return samples;
}

function generateComboWinSamples() {
  // 连击胜利音效：柔和正弦波快速上行音阶
  const freqs = [523, 659, 784, 988, 1047, 1319];
  const noteDur = 0.25;
  const noteGap = 0.09;
  const totalDur = noteGap * 5 + noteDur;
  const totalLen = Math.floor(SAMPLE_RATE * totalDur);
  const parts = [];
  for (let i = 0; i < freqs.length; i++) {
    const tone = generateTone(freqs[i], noteDur, 'sine', 0.25, 0.04, 0.15);
    parts.push({ samples: tone, offset: Math.floor(SAMPLE_RATE * i * noteGap) });
  }
  const mixed = mixSamples(parts, totalLen);
  applyFadeInOut(mixed, 64);
  return mixed;
}

/* ═══════════════════════════════════════════
   WAV 文件写入（真机用）
═══════════════════════════════════════════ */

function writeWavFile(name, samples) {
  return new Promise(function(resolve) {
    try {
      const wavData = encodeWAV(samples);
      const fs = wx.getFileSystemManager();
      const filePath = wx.env.USER_DATA_PATH + '/sfx_' + name + '.wav';

      // 注意：ArrayBuffer 类型的 data 不需要 encoding 参数
      fs.writeFile({
        filePath: filePath,
        data: wavData,
        success: function() {
          _fileCache[name] = filePath;
          console.log('[audio] WAV 写入成功:', name, filePath, 'size:', wavData.byteLength);
          resolve(true);
        },
        fail: function(err) {
          console.warn('[audio] WAV 写入失败:', name, err);
          resolve(false);
        }
      });
    } catch (e) {
      console.warn('[audio] WAV 写入异常:', name, e);
      resolve(false);
    }
  });
}

/**
 * 初始化：生成所有 WAV 文件
 * @returns {Promise}
 */
function initAudio() {
  if (_initPromise) return _initPromise;

  detectAudioType();
  console.log('[audio] 检测到音频类型:', _audioType);

  // Web Audio 模式不需要写文件
  if (_audioType === 'web') {
    _initDone = true;
    _initPromise = Promise.resolve();
    return _initPromise;
  }

  // wx 模式：设置音频选项 + 生成并写入 WAV 文件
  if (_audioType === 'wx') {
    // 设置全局音频选项：iOS 静音模式下也能播放
    try {
      wx.setInnerAudioOption({
        obeyMuteSwitch: false,
        speakerOn: true
      });
      console.log('[audio] InnerAudioOption 设置完成');
    } catch (e) {
      console.warn('[audio] setInnerAudioOption 失败:', e);
    }

    // 检查音效版本号，不匹配则删除旧文件强制重新生成
    try {
      const fs = wx.getFileSystemManager();
      const verPath = wx.env.USER_DATA_PATH + '/sfx_version.txt';
      let needRegen = true;
      try {
        const verStr = fs.readFileSync(verPath, 'utf8');
        if (parseInt(verStr) === SFX_VERSION) needRegen = false;
      } catch (e) { /* 文件不存在，需要生成 */ }
      if (needRegen) {
        console.log('[audio] 音效版本不匹配(v' + SFX_VERSION + ')，重新生成');
        const names = ['pop', 'bomb', 'win', 'combo', 'comboWin',
          'combo_2', 'combo_3', 'combo_4', 'combo_5', 'combo_6',
          'combo_7', 'combo_8', 'combo_9', 'combo_10', 'combo_11', 'combo_12'];
        names.forEach(function(n) {
          try { fs.unlinkSync(wx.env.USER_DATA_PATH + '/sfx_' + n + '.wav'); } catch (e) { /* 忽略 */ }
        });
        // 重置初始化状态，允许重新生成
        _initDone = false;
      }
    } catch (e) {
      console.warn('[audio] 版本检查异常:', e);
    }

    // 连击音效：为每个 combo 等级生成对应频率的 WAV 文件
    // 频率公式与 webPlayCombo 一致：520 + min(combo-2, 10) * 80
    const comboLevels = [];
    for (let lv = 2; lv <= 12; lv++) {
      const freq = 520 + Math.min(lv - 2, 10) * 80;
      comboLevels.push({ name: 'combo_' + lv, freq: freq });
    }

    const soundDefs = [
      { name: 'pop', gen: generatePopSamples },
      { name: 'bomb', gen: generateBombSamples },
      { name: 'win', gen: generateWinSamples },
      { name: 'comboWin', gen: generateComboWinSamples }
    ];
    // 加入 combo 等级文件
    comboLevels.forEach(function(cl) {
      soundDefs.push({ name: cl.name, gen: function() { return generateComboSamplesAtFreq(cl.freq); } });
    });

    const tasks = soundDefs.map(function(def) {
      const samples = def.gen();
      return writeWavFile(def.name, samples);
    });

    _initPromise = Promise.all(tasks).then(function(results) {
      _initDone = true;
      // 写入版本号文件
      try {
        const fs = wx.getFileSystemManager();
        fs.writeFileSync(wx.env.USER_DATA_PATH + '/sfx_version.txt', String(SFX_VERSION), 'utf8');
      } catch (e) { /* 忽略 */ }
      const successCount = results.filter(function(r) { return r; }).length;
      console.log('[audio] WAV 文件初始化完成: ' + successCount + '/' + results.length + ' 成功');
    });

    return _initPromise;
  }

  // none 模式
  _initDone = true;
  _initPromise = Promise.resolve();
  return _initPromise;
}

/* ═══════════════════════════════════════════
   Web Audio 播放（模拟器）
═══════════════════════════════════════════ */

function webPlayPop() {
  try {
    const ac = _webCtx;
    if (!ac) return;
    // 两层混合：带通噪声(0.55, noise=0.15, sine=0.25) + softPop(0.2)
    const dur = 0.12;
    const bufferNode = ac.createBuffer(1, Math.floor(ac.sampleRate * dur), ac.sampleRate);
    const d = bufferNode.getChannelData(0);

    const centerFreq = 800;
    const Q = 3;
    const bandwidth = centerFreq / Q;
    const numFreqs = 5;
    const freqs = [];
    for (let k = 0; k < numFreqs; k++) {
      freqs.push(centerFreq + (k - (numFreqs - 1) / 2) * (bandwidth / numFreqs));
    }
    for (let i = 0; i < d.length; i++) {
      const t = i / ac.sampleRate;
      const env = Math.pow(1 - i / d.length, 3) * 0.55;
      // 带通噪声层
      let val = (Math.random() * 2 - 1) * 0.15 * env;
      for (let f = 0; f < freqs.length; f++) {
        const w = 1 - Math.abs(f - (numFreqs - 1) / 2) / ((numFreqs + 1) / 2);
        val += Math.sin(2 * Math.PI * freqs[f] * t) * w * env * 0.25;
      }
      // softPop 层：800Hz 短正弦脉冲
      const popEnv = Math.exp(-t / 0.012) * 0.2;
      val += Math.sin(2 * Math.PI * 800 * t) * popEnv;
      d[i] = val;
    }
    // 淡入淡出
    const fade = Math.min(32, Math.floor(d.length / 4));
    for (let i = 0; i < fade; i++) { const t = i / fade; d[i] *= t; d[d.length - 1 - i] *= t; }

    const src = ac.createBufferSource();
    const gain = ac.createGain();
    src.buffer = bufferNode;
    src.connect(gain);
    gain.connect(ac.destination);
    gain.gain.setValueAtTime(0.7, ac.currentTime);
    src.start();
    src.stop(ac.currentTime + dur);
  } catch (e) { /* 静默 */ }
}

function webPlayBomb() {
  try {
    const ac = _webCtx;
    if (!ac) return;
    const dur = 1.4;
    const osc = ac.createOscillator();
    const gain = ac.createGain();
    const dist = ac.createWaveShaper();
    const curve = new Float32Array(256);
    for (let i = 0; i < 256; i++) {
      const x = (i * 2) / 256 - 1;
      curve[i] = (Math.PI + 300) * x / (Math.PI + 300 * Math.abs(x));
    }
    dist.curve = curve;
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(80, ac.currentTime);
    osc.frequency.exponentialRampToValueAtTime(18, ac.currentTime + dur);
    gain.gain.setValueAtTime(0.9, ac.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ac.currentTime + dur);
    osc.connect(dist);
    dist.connect(gain);
    gain.connect(ac.destination);
    osc.start();
    osc.stop(ac.currentTime + dur);
  } catch (e) { /* 静默 */ }
}

function webPlayWin() {
  try {
    const ac = _webCtx;
    if (!ac) return;
    const freqs = [523, 659, 784, 1047];
    freqs.forEach(function(f, i) {
      const osc = ac.createOscillator();
      const gain = ac.createGain();
      osc.type = 'sine';
      osc.frequency.value = f;
      gain.gain.setValueAtTime(0, ac.currentTime + i * 0.15);
      gain.gain.linearRampToValueAtTime(0.35, ac.currentTime + i * 0.15 + 0.05);
      gain.gain.exponentialRampToValueAtTime(0.001, ac.currentTime + i * 0.15 + 0.4);
      osc.connect(gain);
      gain.connect(ac.destination);
      osc.start(ac.currentTime + i * 0.15);
      osc.stop(ac.currentTime + i * 0.15 + 0.45);
    });
  } catch (e) { /* 静默 */ }
}

function webPlayCombo(combo) {
  try {
    const ac = _webCtx;
    if (!ac) return;
    const baseFreq = 520 + Math.min(combo - 2, 10) * 80;
    const osc = ac.createOscillator();
    const gain = ac.createGain();
    osc.type = 'sine';  // 改为正弦波，更柔和
    osc.frequency.setValueAtTime(baseFreq, ac.currentTime);
    osc.frequency.linearRampToValueAtTime(baseFreq * 1.5, ac.currentTime + 0.08);
    gain.gain.setValueAtTime(0.2, ac.currentTime);  // 降低音量，不盖过pop
    gain.gain.exponentialRampToValueAtTime(0.001, ac.currentTime + 0.15);
    osc.connect(gain);
    gain.connect(ac.destination);
    osc.start();
    osc.stop(ac.currentTime + 0.18);
  } catch (e) { /* 静默 */ }
}

function webPlayComboWin() {
  try {
    const ac = _webCtx;
    if (!ac) return;
    const freqs = [523, 659, 784, 988, 1047, 1319];
    freqs.forEach(function(f, i) {
      const osc = ac.createOscillator();
      const gain = ac.createGain();
      osc.type = 'sine';  // 改为正弦波，更柔和
      osc.frequency.value = f;
      const t = ac.currentTime + i * 0.09;
      gain.gain.setValueAtTime(0, t);
      gain.gain.linearRampToValueAtTime(0.25, t + 0.04);  // 降低音量
      gain.gain.exponentialRampToValueAtTime(0.001, t + 0.25);
      osc.connect(gain);
      gain.connect(ac.destination);
      osc.start(t);
      osc.stop(t + 0.28);
    });
  } catch (e) { /* 静默 */ }
}

/* ═══════════════════════════════════════════
   InnerAudioContext 播放（真机）
═══════════════════════════════════════════ */

// 其他音效（较长，不需要池）
function wxPlay(name) {
  const filePath = _fileCache[name];
  if (!filePath) {
    console.warn('[audio] 文件未缓存:', name);
    return;
  }

  try {
    const player = wx.createInnerAudioContext();
    player.obeyMuteSwitch = false;
    player.volume = 1;
    player.src = filePath;
    player.onEnded(function() {
      player.destroy();
    });
    player.onError(function(err) {
      console.warn('[audio] InnerAudio 播放错误:', name, err);
      player.destroy();
    });
    player.play();
  } catch (e) {
    console.warn('[audio] InnerAudio 异常:', name, e);
  }
}

/* ═══════════════════════════════════════════
   公开 API
═══════════════════════════════════════════ */

function resumeAudioCtx() {
  if (_audioType === 'web' && _webCtx && _webCtx.state === 'suspended') {
    try { _webCtx.resume(); } catch (e) { /* 忽略 */ }
  }
  // 确保初始化
  initAudio();
}

function getAudioCtx() {
  return _webCtx;
}

function playPopSound() {
  if (_muted) return;
  if (_audioType === 'web') { webPlayPop(); }
  else if (_audioType === 'wx') { wxPlay('pop'); }
}

function playBombSound() {
  if (_muted) return;
  if (_audioType === 'web') { webPlayBomb(); }
  else if (_audioType === 'wx') { wxPlay('bomb'); }
}

function playWinSound() {
  if (_muted) return;
  if (_audioType === 'web') { webPlayWin(); }
  else if (_audioType === 'wx') { wxPlay('win'); }
}

function playComboSound(combo) {
  if (_muted) return;
  if (_audioType === 'web') { webPlayCombo(combo); }
  else if (_audioType === 'wx') {
    var level = Math.min(Math.max(combo, 2), 12);
    wxPlay('combo_' + level);
  }
}

function playComboWinSound() {
  if (_muted) return;
  if (_audioType === 'web') { webPlayComboWin(); }
  else if (_audioType === 'wx') { wxPlay('comboWin'); }
}

function setMuted(muted) {
  _muted = !!muted;
}

function isMuted() {
  return _muted;
}

module.exports = {
  getAudioCtx,
  resumeAudioCtx,
  initAudio,
  setMuted,
  isMuted,
  playPopSound,
  playBombSound,
  playWinSound,
  playComboSound,
  playComboWinSound
};
