/* MusicIm page glue: DOM, file input, AudioContext decoding, clipboard fallback. */
(function () {
  'use strict';
  var C = window.MusicImCore;
  if (!C) { alert('核心脚本未加载'); return; }

  var $ = function (id) { return document.getElementById(id); };
  var state = { file: null, kind: null, result: null, busy: false };

  var AUDIO_EXT = ['mp3', 'wav', 'ogg', 'm4a', 'flac', 'aac'];
  var MIDI_EXT = ['mid', 'midi', 'rmi'];
  var ACCEPT = AUDIO_EXT.concat(MIDI_EXT).map(function (e) { return '.' + e; }).join(',');

  function extOf(name) {
    var i = name.lastIndexOf('.');
    return i >= 0 ? name.slice(i + 1).toLowerCase() : '';
  }
  function kindOf(name) {
    var e = extOf(name);
    if (MIDI_EXT.indexOf(e) >= 0) return 'midi';
    if (AUDIO_EXT.indexOf(e) >= 0) return 'audio';
    return null;
  }
  function humanSize(n) {
    if (n < 1024) return n + ' B';
    if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
    return (n / 1024 / 1024).toFixed(2) + ' MB';
  }
  function fmtDuration(sec) {
    var s = Math.max(0, sec);
    if (s < 60) return s.toFixed(2) + ' 秒';
    var m = Math.floor(s / 60), r = s - m * 60;
    return m + ' 分 ' + (r < 10 ? '0' : '') + r.toFixed(1) + ' 秒';
  }
  function setStatus(text, cls) {
    var el = $('status');
    el.textContent = text || '';
    el.className = 'status' + (cls ? ' ' + cls : '');
  }
  function showError(msg) {
    var el = $('error');
    el.textContent = msg || '';
    el.style.display = msg ? 'block' : 'none';
  }
  function setBusy(b) {
    state.busy = b;
    $('btn-convert').disabled = b;
    $('btn-convert').textContent = b ? '转换中…' : '开始转换';
    $('dropzone').classList.toggle('busy', b);
  }

  // ------------------------------------------------------------ file selection
  function acceptFile(file) {
    if (!file) return;
    var kind = kindOf(file.name);
    if (!kind) {
      showError('不支持的文件类型：' + (file.name || '未知') + '。支持 mp3/wav/ogg/m4a/flac/aac 音频与 mid/midi/rmi 曲谱。');
      return;
    }
    showError('');
    state.file = file;
    state.kind = kind;
    state.result = null;
    $('result-card').classList.remove('has-result');
    $('btn-copy').disabled = true;
    $('file-meta').textContent = file.name + ' · ' + humanSize(file.size) + ' · ' + (kind === 'midi' ? 'MIDI 曲谱' : '音频');
    $('file-meta').style.display = 'block';
    $('code').value = '';
    $('stats').classList.remove('show');
    // reset stats
    $('st-notes').textContent = '—'; $('st-dur').textContent = '—'; $('st-tracks').textContent = '—'; $('st-arb').textContent = '—';
    $('extra-info').textContent = '';
    $('warn-box').style.display = 'none';
    var isMidi = kind === 'midi';
    ['timbre', 'range', 'polyphony'].forEach(function (id) { $(id).disabled = !isMidi; });
    $('bpm-auto').disabled = isMidi;
    $('bpm-auto-wrap').classList.toggle('disabled', isMidi);
    $('midi-only-note').style.display = isMidi ? 'none' : 'block';
    if (!isMidi) {
      $('timbre').value = 'gm'; $('range').value = '0'; $('polyphony').value = 'chord';
    }
    var nm = file.name.replace(/\.[^.]+$/, '').trim();
    // 新文件名不合规时清空旧歌名，避免沿用上一首的名字
    $('songname').value = '';
    if (nm && C.charCount(nm) <= C.NAME_MAX_CHARS) $('songname').value = nm;
    $('name-count').textContent = C.charCount($('songname').value) + '/24';
    setStatus(kind === 'midi' ? '已选择 MIDI 曲谱，点击「开始转换」。' : '已选择音频。音频路径只提取一条主旋律，建议优先使用 MIDI。');
  }

  function bindDrop() {
    var dz = $('dropzone');
    ['dragenter', 'dragover'].forEach(function (ev) {
      dz.addEventListener(ev, function (e) { e.preventDefault(); e.stopPropagation(); dz.classList.add('drag'); });
    });
    ['dragleave', 'drop'].forEach(function (ev) {
      dz.addEventListener(ev, function (e) { e.preventDefault(); e.stopPropagation(); dz.classList.remove('drag'); });
    });
    dz.addEventListener('drop', function (e) {
      var files = e.dataTransfer && e.dataTransfer.files;
      if (files && files.length) acceptFile(files[0]);
    });
    $('file-input').addEventListener('change', function (e) {
      if (e.target.files && e.target.files.length) acceptFile(e.target.files[0]);
      e.target.value = '';
    });
    window.addEventListener('dragover', function (e) { e.preventDefault(); });
    window.addEventListener('drop', function (e) { e.preventDefault(); });
  }

  // ------------------------------------------------------------ audio decoding
  function mixToMono(audioBuffer) {
    var ch = audioBuffer.numberOfChannels || 1;
    var len = audioBuffer.length;
    var out = new Float32Array(len);
    for (var c = 0; c < ch; c++) {
      var data = audioBuffer.getChannelData(c);
      for (var i = 0; i < len; i++) out[i] += data[i];
    }
    if (ch > 1) for (var j = 0; j < len; j++) out[j] /= ch;
    return out;
  }

  // 二阶低通（RBJ biquad）：降采样前先抗混叠，否则 44.1k→11.025k 的高频会折进旋律频段造出伪音高
  function lowpass(input, fs, fc, q) {
    var w0 = 2 * Math.PI * fc / fs, cosw = Math.cos(w0), alpha = Math.sin(w0) / (2 * (q || 0.70710678));
    var b0 = (1 - cosw) / 2, b1 = 1 - cosw, b2 = (1 - cosw) / 2;
    var a0 = 1 + alpha, a1 = -2 * cosw, a2 = 1 - alpha;
    b0 /= a0; b1 /= a0; b2 /= a0; a1 /= a0; a2 /= a0;
    var out = new Float32Array(input.length);
    var x1 = 0, x2 = 0, y1 = 0, y2 = 0;
    for (var i = 0; i < input.length; i++) {
      var x0 = input[i];
      var y0 = b0 * x0 + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
      out[i] = y0;
      x2 = x1; x1 = x0; y2 = y1; y1 = y0;
    }
    return out;
  }

  function resampleLinear(input, fromRate, toRate) {
    if (fromRate === toRate) return input;
    var ratio = fromRate / toRate;
    // 抽取前先低通到目标奈奎斯特频率的一半，避免混叠
    var pre = (fromRate > toRate * 1.01) ? lowpass(input, fromRate, toRate * 0.45, 0.70710678) : input;
    var outLen = Math.max(1, Math.floor(pre.length / ratio));
    var out = new Float32Array(outLen);
    for (var i = 0; i < outLen; i++) {
      var pos = i * ratio, i0 = Math.floor(pos), frac = pos - i0;
      var a = pre[i0] || 0, b = pre[Math.min(pre.length - 1, i0 + 1)] || 0;
      out[i] = a + (b - a) * frac;
    }
    return out;
  }

  function decodeAudioToMono(arrayBuffer) {
    var TARGET = 11025;
    // Preferred: decode directly at 11025 Hz mono using OfflineAudioContext.
    var OAC = window.OfflineAudioContext || window.webkitOfflineAudioContext;
    var firstError = null;
    if (OAC) {
      return new Promise(function (resolve, reject) {
        var ctx;
        try { ctx = new OAC(1, 1, TARGET); } catch (e) { reject(e); return; }
        var settled = false;
        function ok(buf) {
          if (settled) return; settled = true;
          try {
            // Some browsers ignore the context rate in decodeAudioData; resample if needed.
            var mono = mixToMono(buf);
            resolve(buf.sampleRate === TARGET ? mono : resampleLinear(mono, buf.sampleRate, TARGET));
          } catch (e) { reject(e); }
        }
        function bad(err) {
          if (settled) return; settled = true; reject(err || new Error('decode failed'));
        }
        try {
          var p = ctx.decodeAudioData(arrayBuffer.slice(0), ok, bad);
          if (p && p.then) p.then(ok, bad);
        } catch (e) { bad(e); }
      }).catch(function (err) {
        firstError = err;
        return decodeFallback(arrayBuffer, TARGET);
      });
    }
    return decodeFallback(arrayBuffer, TARGET);
  }

  function decodeFallback(arrayBuffer, TARGET) {
    var AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return Promise.reject(new Error('当前浏览器不支持 Web Audio，无法解码音频'));
    var ac;
    try { ac = new AC(); } catch (e) { return Promise.reject(new Error('无法创建 AudioContext：' + e.message)); }
    return new Promise(function (resolve, reject) {
      var settled = false;
      function ok(buf) {
        if (settled) return; settled = true;
        try {
          var mono = mixToMono(buf);
          var res = resampleLinear(mono, buf.sampleRate, TARGET);
          if (ac.close) { try { ac.close(); } catch (e) {} }
          resolve(res);
        } catch (e) { reject(e); }
      }
      function bad(err) {
        if (settled) return; settled = true;
        if (ac.close) { try { ac.close(); } catch (e) {} }
        reject(new Error('浏览器无法解码该音频（格式不受支持或文件损坏）'));
      }
      try {
        var p = ac.decodeAudioData(arrayBuffer.slice(0), ok, bad);
        if (p && p.then) p.then(ok, bad);
      } catch (e) { bad(e); }
    });
  }

  // ------------------------------------------------------------ conversion
  function readBpm() {
    var raw = $('bpm').value.trim();
    if (!/^[0-9]+$/.test(raw)) throw new Error('BPM 必须是 40~300 的整数');
    var bpm = parseInt(raw, 10);
    if (bpm < 40 || bpm > 300) throw new Error('BPM 必须在 40~300 之间（当前 ' + bpm + '）');
    return bpm;
  }

  function showResult(r) {
    state.result = r;
    $('code').value = r.code;
    $('result-card').classList.add('has-result');
    $('btn-copy').disabled = false;
    $('stats').classList.add('show');
    $('st-notes').textContent = String(r.noteCount);
    $('st-dur').textContent = fmtDuration(r.durationSec);
    $('st-tracks').textContent = String(r.trackCount);
    $('st-arb').textContent = String(r.stats.droppedByArbitration);
    var bpmText = 'BPM：' + r.bpm;
    if (r.stats.bpmAuto) bpmText += r.stats.bpmDetected ? '（自动检测）' : '（自动检测失败，用输入值）';
    var parts = ['歌名：' + r.name, bpmText, '曲谱码 ' + r.textLength + ' 字符', 'payload ' + r.payloadBytes + ' 字节'];
    if (r.stats.droppedTracks > 0) {
      parts.push('超过 9 轨上限，丢弃 ' + r.stats.droppedTracks + ' 轨（' + r.stats.droppedNotes + ' 个音符）');
    }
    $('extra-info').textContent = parts.join(' · ');
    var warn = '';
    if (r.stats.droppedTracks > 0) {
      warn = '注意：音色轨超过 9 条上限，已保留音符数最多的 9 轨，显式丢弃 ' + r.stats.droppedTracks + ' 轨、共 ' + r.stats.droppedNotes + ' 个音符。';
    }
    if (r.stats.midiNotes !== undefined) {
      warn += (warn ? ' ' : '') + 'MIDI 原始音符 ' + r.stats.midiNotes + ' 个 → 输出 ' + r.noteCount + ' 个。';
    }
    if (r.stats._warn) {
      warn += (warn ? ' ' : '') + r.stats._warn + '（超过 8192 个会直接报错，不会截断）。';
    }
    if (warn) { $('warn-box').textContent = warn; $('warn-box').style.display = 'block'; }
  }

  function doConvert() {
    if (state.busy) return;
    showError('');
    if (!state.file) { showError('请先拖入或选择一个音频 / MIDI 文件'); return; }
    var name, bpm;
    var bpmAuto = state.kind === 'audio' && $('bpm-auto').checked;
    try {
      name = C.normalizeName($('songname').value);
      $('songname').value = name;
    } catch (e) { showError(e.message || String(e)); return; }
    try {
      bpm = readBpm();
    } catch (e) {
      if (!bpmAuto) { showError(e.message || String(e)); return; }
      bpm = 120; // 自动检测模式下 BPM 输入框只是兜底，非法值不阻塞转换
    }

    setBusy(true);
    $('result-card').classList.remove('has-result');
    $('btn-copy').disabled = true;
    setStatus(state.kind === 'midi' ? '正在解析 MIDI…' : '正在解码音频并提取旋律（较长的曲子需要几秒）…');

    // Yield once so the status text paints before the synchronous DSP starts.
    setTimeout(function () {
      var file = state.file;
      var work;
      if (state.kind === 'midi') {
        work = file.arrayBuffer().then(function (ab) {
          var bytes = new Uint8Array(ab);
          return C.convertMidi(bytes, {
            name: name, bpm: bpm,
            polyphony: $('polyphony').value,
            rangeShift: parseInt($('range').value, 10),
            timbre: $('timbre').value
          });
        });
      } else {
        work = file.arrayBuffer()
          .then(function (ab) { return decodeAudioToMono(ab); })
          .then(function (mono) {
            setStatus('正在分析音头、速度与逐帧音高（频谱通量 + YIN）…');
            return new Promise(function (resolve) { setTimeout(function () { resolve(mono); }, 30); });
          })
          .then(function (mono) {
            var res = C.convertAudio(mono, 11025, { name: name, bpm: bpm, bpmAuto: bpmAuto });
            if (res.noteCount > 8000) {
              res.stats._warn = '音符数接近 8192 上限';
            }
            return res;
          });
      }
      work.then(function (r) {
        showResult(r);
        document.dispatchEvent(new CustomEvent('si:converted', { detail: {
          type: 'music', title: r.name || state.file.name, fileName: state.file.name || '',
          code: r.code,
          meta: { noteCount: r.noteCount, durationSec: r.durationSec,
                  trackCount: r.trackCount, bpm: r.bpm,
                  droppedByArbitration: r.stats.droppedByArbitration }
        } }));
        setStatus('转换完成：已生成 SI1 曲谱码。点「复制到剪贴板」，进游戏输入 /musicim read。', 'ok');
        setBusy(false);
      }).catch(function (e) {
        var msg = e && e.message ? e.message : String(e);
        if (e && e.name === 'MidiError') msg = 'MIDI 解析失败：' + msg;
        showError(msg);
        setStatus('转换失败。', 'err');
        setBusy(false);
      });
    }, 40);
  }

  // ------------------------------------------------------------ clipboard (3-stage fallback)
  function copyToClipboard(text) {
    // Stage 1: async Clipboard API (HTTPS / localhost only)
    if (navigator.clipboard && window.isSecureContext && navigator.clipboard.writeText) {
      return navigator.clipboard.writeText(text).then(function () { return 'clipboard'; }, function () { return stage2(text); });
    }
    return Promise.resolve(stage2(text));
  }
  function stage2(text) {
    try {
      var ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed'; ta.style.top = '0'; ta.style.left = '-9999px'; ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.focus(); ta.select(); ta.setSelectionRange(0, text.length);
      var ok = false;
      try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
      document.body.removeChild(ta);
      if (ok) return 'execCommand';
    } catch (e) { /* fall through */ }
    // Stage 3: select the code textarea and ask for Ctrl+C
    var codeEl = $('code');
    codeEl.focus(); codeEl.select();
    try { codeEl.setSelectionRange(0, text.length); } catch (e) {}
    return 'manual';
  }
  function onCopy() {
    if (!state.result) return;
    var text = state.result.code;
    copyToClipboard(text).then(function (how) {
      if (how === 'clipboard') setStatus('已复制到剪贴板（Clipboard API）。进游戏输入 /musicim read。', 'ok');
      else if (how === 'execCommand') setStatus('已复制到剪贴板（execCommand 兜底）。进游戏输入 /musicim read。', 'ok');
      else setStatus('自动复制被浏览器拦截：曲谱码已全选，请按 Ctrl+C（Mac 为 ⌘C）复制，然后进游戏输入 /musicim read。', 'warn');
      $('copy-hint').textContent = how === 'manual' ? '已全选，请按 Ctrl+C' : '已复制 ✓';
      setTimeout(function () { $('copy-hint').textContent = ''; }, 3500);
    });
  }
  function onSelectCode() {
    var el = $('code');
    if (el.value) { el.focus(); el.select(); setStatus('已全选曲谱码，可按 Ctrl+C 复制。'); }
  }

  // ------------------------------------------------------------ built-in self test
  // Minimal scale.mid bytes (same as tests/fixtures/scale.mid), hex-encoded.
  var SCALE_HEX = '4D546864000000060000000101E04D54726B0000005E00FF510307A12000C000' +
    '00903C648170803C408170903E648170803E408170904064817080404081709041648170' +
    '804140817090436481708043408170904564817080454081709047648170804740817090' +
    '486481708048408170FF2F00';

  function hexToBytes(hex) {
    var out = new Uint8Array(hex.length / 2);
    for (var i = 0; i < out.length; i++) out[i] = parseInt(hex.substr(i * 2, 2), 16);
    return out;
  }

  function runSelfTest() {
    var results = [];
    function check(name, fn) {
      try { fn(); results.push({ ok: true, name: name, detail: '' }); }
      catch (e) { results.push({ ok: false, name: name, detail: (e && e.message) || String(e) }); }
    }
    function eq(a, b, msg) { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error((msg || '') + ' 期望 ' + JSON.stringify(b) + ' 实际 ' + JSON.stringify(a)); }

    check('CRC32 固定向量 123456789 / 空串', function () {
      eq(C.hex8(C.crc32('123456789')), 'CBF43926');
      eq(C.hex8(C.crc32('')), '00000000');
    });
    var code = null, info = null;
    check('scale.mid → SI1 编码（8 音 / harp / 音阶）', function () {
      var r = C.convertMidi(hexToBytes(SCALE_HEX), { name: 'C大调音阶', bpm: 120 });
      code = r.code; info = r;
      eq(r.noteCount, 8);
      eq(r.tracks[0].instrument, 0);
      eq(r.tracks[0].notes.map(function (n) { return n.pitch; }), [0, 2, 4, 5, 7, 9, 11, 12]);
      eq(r.tracks[0].notes.map(function (n) { return n.grid; }), [0, 16, 32, 48, 64, 80, 96, 112]);
      if (code.indexOf('SI1 MU1 ') !== 0) throw new Error('前缀错误');
    });
    check('SI1 解码回读一致', function () {
      if (!code) throw new Error('上一步未生成码');
      var d = C.decodeCode(code);
      eq(d.name, 'C大调音阶'); eq(d.bpm, 120); eq(d.trackCount, 1); eq(d.noteCount, 8);
      eq(d.tracks[0].notes.map(function (n) { return n.pitch; }), [0, 2, 4, 5, 7, 9, 11, 12]);
      eq(d.maxGrid, 112);
    });
    check('改一个字符 → 报 CRC 失败', function () {
      var i = code.length - 8; // first hex digit of crc8
      var bad = code.slice(0, i) + (code.charAt(i) === 'A' ? 'B' : 'A') + code.slice(i + 1);
      var got = null; try { C.decodeCode(bad); } catch (e) { got = e.code; }
      eq(got, 'CRC');
    });
    check('子类型不是 MU1 → NOT_MU1', function () {
      var got = null; try { C.decodeCode('SI1 XX YQ 120 1 AAAA 00000000'); } catch (e) { got = e.code; }
      eq(got, 'NOT_MU1');
    });
    check('空剪贴板 → EMPTY', function () {
      var got = null; try { C.decodeCode('   '); } catch (e) { got = e.code; }
      eq(got, 'EMPTY');
    });

    var html = results.map(function (r) {
      return '<div class="' + (r.ok ? 'ok' : 'fail') + '">' + (r.ok ? '✓' : '✗') + ' ' + escapeHtml(r.name) + (r.detail ? ' — ' + escapeHtml(r.detail) : '') + '</div>';
    }).join('');
    var passed = results.filter(function (r) { return r.ok; }).length;
    $('selftest-out').innerHTML = '<div class="st-title">内置自检：' + passed + ' / ' + results.length + ' 通过</div>' + html;
    $('selftest-out').style.display = 'block';
    return passed === results.length;
  }
  function escapeHtml(s) {
    return String(s).replace(/[&<>"]/g, function (c) { return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]; });
  }

  // ------------------------------------------------------------ init
  function init() {
    bindDrop();
    $('dropzone').addEventListener('click', function (e) {
      if (e.target && e.target.id === 'btn-pick') return;
      $('file-input').click();
    });
    $('btn-pick').addEventListener('click', function (e) { e.stopPropagation(); $('file-input').click(); });
    $('btn-convert').addEventListener('click', doConvert);
    $('btn-copy').addEventListener('click', onCopy);
    $('code').addEventListener('click', onSelectCode);
    $('btn-self-test').addEventListener('click', runSelfTest);
    $('file-input').setAttribute('accept', ACCEPT);
    $('songname').addEventListener('input', function () {
      var cc = C.charCount($('songname').value);
      $('name-count').textContent = cc + '/24';
      $('name-count').style.color = cc > 24 ? '#ff6b6b' : '';
    });
    $('name-count').textContent = '0/24';
    if (/[?&]selftest=1/.test(window.location.search)) runSelfTest();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
