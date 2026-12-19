/*
 * MusicIm Core - SI1 MU1 codec, SMF parser, audio melody extraction.
 * Pure JS, no DOM, no network. Runs in browsers and Node (tests).
 * Single source of truth: SPEC-si1-music.md
 */
(function (global) {
  'use strict';

  var VERSION = 1;
  var MAX_TEXT = 500000;
  var MAX_PAYLOAD = 102400;
  var MAX_TOTAL_NOTES = 8192;
  var MAX_NOTES_PER_TRACK = 4096;
  var MAX_TRACKS = 9;
  var MIN_BPM = 40;
  var MAX_BPM = 300;
  var NAME_MAX_CHARS = 24;
  var NAME_MAX_BYTES = 72;
  var DEFAULT_NAME = '\u672a\u547d\u540d'; // 未命名

  var INSTRUMENTS = ['harp', 'bass', 'guitar', 'flute', 'bell', 'chime', 'xylophone',
    'pling', 'banjo', 'bit', 'iron_xylophone', 'cow_bell', 'didgeridoo', 'snare', 'hat', 'bd',
    // 16~22：MMS 的“非音符”音效（模组端按原样 playsound，不加 note. 前缀）
    'fizz', 'rain', 'parrot', 'breeze', 'explode', 'trumpet', 'amethyst'];

  // GM program (0..127) -> instrument id，采用 MMS（MIDI-MCSTRUCTURE_NEXT）的映射：
  // 弦乐/拨弦/人声等细分音色分别落到 pling/guitar/bell/xylophone/chime/flute/bit 等 16 种音效；
  // 工具里 note block 不存在的音效（orchestra_hit/rain/crystal/trumpet/cymbal 等）就近归并。
  var GM_TO_INST = [
    0, 7, 7, 0, 0, 0, 2, 10,
    10, 4, 4, 10, 10, 6, 5, 0,
    3, 3, 3, 3, 3, 3, 3, 3,
    2, 2, 2, 2, 2, 2, 1, 1,
    1, 2, 2, 1, 1, 1, 1, 1,
    3, 3, 3, 12, 0, 7, 0, 10,
    3, 3, 3, 3, 12, 3, 3, 4,
    3, 3, 3, 9, 3, 3, 3, 3,
    3, 2, 1, 12, 3, 3, 12, 3,
    3, 3, 3, 3, 3, 8, 3, 3,
    9, 9, 9, 9, 9, 3, 3, 4,
    8, 3, 9, 4, 12, 10, 9, 9,
    17, 0, 22, 0, 0, 0, 0, 0,
    0, 8, 0, 0, 6, 3, 3, 3,
    11, 0, 14, 6, 15, 13, 13, 16,
    0, 0, 0, 18, 9, 19, 14, 20
  ];

  // GM 打击乐（通道 10）音符 -> 音效 id，同样对齐 MMS 的 percussion 表；
  // 未列出的鼓/镲统一按 hat 处理（比原来一律 bd 更接近原曲）。
  var DRUM_MAP = {
    31: 14, 33: 13, 34: 14, 35: 15, 36: 13, 37: 14, 38: 14, 39: 14, 40: 14, 41: 15, 42: 16, 43: 14, 44: 16, 45: 15, 46: 16, 47: 13, 48: 14, 50: 14, 56: 11, 69: 16, 82: 16, 83: 4, 84: 4
  };

  function drumInstrument(midiPitch) {
    var id = DRUM_MAP[midiPitch];
    return (id === undefined) ? 16 : id;
  }

  function instrumentForPitch(pitch) {
    if (pitch < 10) return 1; // bass
    if (pitch > 15) return 3; // flute
    return 0; // harp
  }

  function SI1Error(code, message) {
    this.name = 'SI1Error';
    this.code = code;
    this.message = message;
  }
  SI1Error.prototype = Object.create(Error.prototype);
  SI1Error.prototype.constructor = SI1Error;

  function fail(code, message) { throw new SI1Error(code, message); }

  // ---------------------------------------------------------------- UTF-8
  function utf8Encode(str) {
    if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(str);
    var out = [];
    for (var i = 0; i < str.length; i++) {
      var c = str.charCodeAt(i);
      if (c >= 0xD800 && c <= 0xDBFF) {
        var c2 = str.charCodeAt(++i);
        c = 0x10000 + ((c - 0xD800) << 10) + (c2 - 0xDC00);
      }
      if (c < 0x80) out.push(c);
      else if (c < 0x800) out.push(0xC0 | (c >> 6), 0x80 | (c & 63));
      else if (c < 0x10000) out.push(0xE0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
      else out.push(0xF0 | (c >> 18), 0x80 | ((c >> 12) & 63), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
    }
    return new Uint8Array(out);
  }

  function utf8DecodeStrict(bytes) {
    if (typeof TextDecoder !== 'undefined') {
      try {
        return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
      } catch (e) {
        fail('FORMAT', '\u6b4c\u540d\u4e0d\u662f\u5408\u6cd5\u7684 UTF-8 \u7f16\u7801');
      }
    }
    // manual strict fallback
    var s = '', i = 0, n = bytes.length;
    while (i < n) {
      var b = bytes[i++];
      if (b < 0x80) s += String.fromCharCode(b);
      else if (b >= 0xC2 && b < 0xE0) {
        if (i >= n || (bytes[i] & 0xC0) !== 0x80) fail('FORMAT', '\u6b4c\u540d\u4e0d\u662f\u5408\u6cd5\u7684 UTF-8 \u7f16\u7801');
        s += String.fromCharCode(((b & 31) << 6) | (bytes[i++] & 63));
      } else if (b >= 0xE0 && b < 0xF0) {
        if (i + 1 >= n || (bytes[i] & 0xC0) !== 0x80 || (bytes[i + 1] & 0xC0) !== 0x80) fail('FORMAT', '\u6b4c\u540d\u4e0d\u662f\u5408\u6cd5\u7684 UTF-8 \u7f16\u7801');
        var c3 = ((b & 15) << 12) | ((bytes[i] & 63) << 6) | (bytes[i + 1] & 63);
        if (c3 < 0x800 || (c3 >= 0xD800 && c3 <= 0xDFFF)) fail('FORMAT', '\u6b4c\u540d\u4e0d\u662f\u5408\u6cd5\u7684 UTF-8 \u7f16\u7801');
        s += String.fromCharCode(c3); i += 2;
      } else if (b >= 0xF0 && b < 0xF5) {
        if (i + 2 >= n || (bytes[i] & 0xC0) !== 0x80 || (bytes[i + 1] & 0xC0) !== 0x80 || (bytes[i + 2] & 0xC0) !== 0x80) fail('FORMAT', '\u6b4c\u540d\u4e0d\u662f\u5408\u6cd5\u7684 UTF-8 \u7f16\u7801');
        var c4 = ((b & 7) << 18) | ((bytes[i] & 63) << 12) | ((bytes[i + 1] & 63) << 6) | (bytes[i + 2] & 63);
        if (c4 < 0x10000 || c4 > 0x10FFFF) fail('FORMAT', '\u6b4c\u540d\u4e0d\u662f\u5408\u6cd5\u7684 UTF-8 \u7f16\u7801');
        c4 -= 0x10000;
        s += String.fromCharCode(0xD800 + (c4 >> 10), 0xDC00 + (c4 & 1023)); i += 3;
      } else fail('FORMAT', '\u6b4c\u540d\u4e0d\u662f\u5408\u6cd5\u7684 UTF-8 \u7f16\u7801');
    }
    return s;
  }

  function charCount(str) {
    var n = 0;
    for (var i = 0; i < str.length; i++) {
      var c = str.charCodeAt(i);
      if (c >= 0xD800 && c <= 0xDBFF && i + 1 < str.length) {
        var d = str.charCodeAt(i + 1);
        if (d >= 0xDC00 && d <= 0xDFFF) i++;
      }
      n++;
    }
    return n;
  }

  // ---------------------------------------------------------------- CRC32
  var CRC_TABLE = (function () {
    var t = new Uint32Array(256);
    for (var n = 0; n < 256; n++) {
      var c = n;
      for (var k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
      t[n] = c >>> 0;
    }
    return t;
  })();

  function crc32(bytesOrString) {
    var bytes = (typeof bytesOrString === 'string') ? utf8Encode(bytesOrString) : bytesOrString;
    var c = 0xFFFFFFFF;
    for (var i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xFF] ^ (c >>> 8);
    return (c ^ 0xFFFFFFFF) >>> 0;
  }

  function hex8(n) {
    var s = (n >>> 0).toString(16).toUpperCase();
    while (s.length < 8) s = '0' + s;
    return s;
  }

  // ---------------------------------------------------------------- base64url (no padding, strict)
  var B64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
  var B64_LOOKUP = (function () {
    var m = {};
    for (var i = 0; i < 64; i++) m[B64_ALPHABET.charAt(i)] = i;
    return m;
  })();

  function b64urlEncode(bytes) {
    var out = '', i = 0, n = bytes.length;
    while (i + 2 < n) {
      var v = (bytes[i] << 16) | (bytes[i + 1] << 8) | bytes[i + 2];
      out += B64_ALPHABET.charAt((v >> 18) & 63) + B64_ALPHABET.charAt((v >> 12) & 63) +
        B64_ALPHABET.charAt((v >> 6) & 63) + B64_ALPHABET.charAt(v & 63);
      i += 3;
    }
    if (i < n) {
      var rem = n - i;
      var v2 = bytes[i] << 16;
      if (rem === 2) v2 |= bytes[i + 1] << 8;
      out += B64_ALPHABET.charAt((v2 >> 18) & 63) + B64_ALPHABET.charAt((v2 >> 12) & 63);
      if (rem === 2) out += B64_ALPHABET.charAt((v2 >> 6) & 63);
    }
    return out;
  }

  // Returns {bytes} or throws string reason.
  function b64urlDecodeRaw(str) {
    if (typeof str !== 'string' || str.length === 0) throw 'empty';
    if (!/^[A-Za-z0-9_-]+$/.test(str)) throw 'charset';
    if (str.length % 4 === 1) throw 'length';
    var out = [], i = 0, n = str.length;
    while (i < n) {
      var c0 = B64_LOOKUP[str.charAt(i++)];
      var c1 = (i < n) ? B64_LOOKUP[str.charAt(i++)] : 0;
      var c2 = (i < n) ? B64_LOOKUP[str.charAt(i++)] : -1;
      var c3 = (i < n) ? B64_LOOKUP[str.charAt(i++)] : -1;
      out.push(((c0 << 2) | (c1 >> 4)) & 0xFF);
      if (c2 >= 0) out.push(((c1 & 15) << 4 | (c2 >> 2)) & 0xFF);
      if (c3 >= 0) out.push(((c2 & 3) << 6 | c3) & 0xFF);
    }
    return new Uint8Array(out);
  }

  // Strict: charset, length, canonical trailing bits, no padding.
  function b64urlDecodeStrict(str) {
    var bytes = b64urlDecodeRaw(str);
    if (b64urlEncode(bytes) !== str) throw 'noncanonical';
    return bytes;
  }

  // ---------------------------------------------------------------- name / envelope codec
  function normalizeName(name) {
    var s = (name === null || name === undefined) ? '' : String(name).trim();
    if (s === '') s = DEFAULT_NAME;
    var cc = charCount(s);
    if (cc < 1 || cc > NAME_MAX_CHARS) {
      fail('NAME', '\u6b4c\u540d\u957f\u5ea6\u5fc5\u987b\u4e3a 1~' + NAME_MAX_CHARS + ' \u5b57\uff08\u5b9e\u9645 ' + cc + ' \u5b57\uff09');
    }
    var bytes = utf8Encode(s);
    if (bytes.length > NAME_MAX_BYTES) {
      fail('NAME', '\u6b4c\u540d UTF-8 \u7f16\u7801\u8d85\u8fc7 ' + NAME_MAX_BYTES + ' \u5b57\u8282\uff08\u5b9e\u9645 ' + bytes.length + ' \u5b57\u8282\uff09');
    }
    return s;
  }

  function encodeLeb128(value) {
    if (value < 0 || value > 0xFFFFFFFF) fail('ENCODE', 'deltaGrid \u8d85\u51fa\u8303\u56f4');
    var out = [];
    do {
      var b = value % 128;
      value = Math.floor(value / 128);
      if (value > 0) b |= 0x80;
      out.push(b);
    } while (value > 0);
    return out;
  }

  function encodePayload(tracks) {
    var bytes = [VERSION, 0, tracks.length];
    for (var t = 0; t < tracks.length; t++) {
      var tr = tracks[t];
      bytes.push(tr.instrument, (tr.notes.length >> 8) & 0xFF, tr.notes.length & 0xFF);
      var prev = 0;
      for (var i = 0; i < tr.notes.length; i++) {
        var n = tr.notes[i];
        if (!(n.grid >= 0) || Math.floor(n.grid) !== n.grid) fail('ENCODE', '\u7b2c ' + (t + 1) + ' \u8f68\u7b2c ' + (i + 1) + ' \u4e2a\u97f3\u7b26 grid \u975e\u6cd5');
        if (i > 0 && n.grid < prev) fail('ENCODE', '\u7b2c ' + (t + 1) + ' \u8f68\u7b2c ' + (i + 1) + ' \u4e2a\u97f3\u7b26 grid \u672a\u5347\u5e8f');
        var delta = n.grid - prev;
        var leb = encodeLeb128(delta);
        for (var k = 0; k < leb.length; k++) bytes.push(leb[k]);
        if (!(n.pitch >= 0 && n.pitch <= 24) || Math.floor(n.pitch) !== n.pitch) fail('ENCODE', '\u7b2c ' + (t + 1) + ' \u8f68\u7b2c ' + (i + 1) + ' \u4e2a\u97f3\u7b26 pitch \u975e\u6cd5');
        bytes.push(n.pitch);
        prev = n.grid;
      }
    }
    return new Uint8Array(bytes);
  }

  /**
   * Encode a full SI1 MU1 code.
   * meta: { name, bpm, tracks: [{instrument, notes:[{grid,pitch}]}] }
   */
  function encodeCode(meta) {
    if (!meta || typeof meta !== 'object') fail('ENCODE', 'encodeCode \u53c2\u6570\u65e0\u6548');
    var name = normalizeName(meta.name);
    var bpm = meta.bpm;
    if (typeof bpm !== 'number' || Math.floor(bpm) !== bpm || bpm < MIN_BPM || bpm > MAX_BPM) {
      fail('ENCODE', 'BPM \u5fc5\u987b\u662f ' + MIN_BPM + '~' + MAX_BPM + ' \u7684\u6574\u6570');
    }
    var tracks = meta.tracks || [];
    if (tracks.length < 1 || tracks.length > MAX_TRACKS) fail('ENCODE', '\u8f68\u6570\u5fc5\u987b\u4e3a 1~' + MAX_TRACKS);
    var total = 0;
    var cleanTracks = [];
    for (var t = 0; t < tracks.length; t++) {
      var tr = tracks[t];
      var inst = tr.instrument;
      if (typeof inst !== 'number' || Math.floor(inst) !== inst || inst < 0 || inst >= INSTRUMENTS.length) fail('ENCODE', '\u7b2c ' + (t + 1) + ' \u8f68\u4e50\u5668 id \u975e\u6cd5');
      var notes = tr.notes || [];
      if (notes.length < 1 || notes.length > MAX_NOTES_PER_TRACK) fail('ENCODE', '\u7b2c ' + (t + 1) + ' \u8f68\u97f3\u7b26\u6570\u5fc5\u987b\u4e3a 1~' + MAX_NOTES_PER_TRACK + '\uff08\u5b9e\u9645 ' + notes.length + '\uff09');
      total += notes.length;
      cleanTracks.push({ instrument: inst, notes: notes });
    }
    if (total > MAX_TOTAL_NOTES) fail('TOO_MANY_NOTES', '\u5168\u66f2\u603b\u97f3\u7b26\u6570\u8d85\u8fc7 ' + MAX_TOTAL_NOTES + '\uff08\u5b9e\u9645 ' + total + '\uff09\uff0c\u4e0d\u81ea\u52a8\u622a\u65ad');
    var payload = encodePayload(cleanTracks);
    if (payload.length > MAX_PAYLOAD) fail('TOO_LARGE', 'payload \u7f16\u7801\u540e ' + payload.length + ' \u5b57\u8282\uff0c\u8d85\u8fc7 ' + MAX_PAYLOAD + ' \u5b57\u8282\u4e0a\u9650');
    var nameB64 = b64urlEncode(utf8Encode(name));
    var bpmField = String(bpm);
    while (bpmField.length < 3) bpmField = '0' + bpmField;
    var tcField = String(cleanTracks.length);
    var payloadB64 = b64urlEncode(payload);
    var body = 'SI1 MU1 ' + nameB64 + ' ' + bpmField + ' ' + tcField + ' ' + payloadB64;
    var code = body + ' ' + hex8(crc32(body));
    if (code.length > MAX_TEXT) fail('TOO_LARGE', '\u66f2\u8c31\u7801\u957f\u5ea6 ' + code.length + ' \u8d85\u8fc7 ' + MAX_TEXT + ' \u5b57\u7b26\u4e0a\u9650\uff0c\u4e0d\u81ea\u52a8\u622a\u65ad');
    return code;
  }

  // ---------------------------------------------------------------- decode / validate (strict order)
  function decodeCode(raw) {
    if (typeof raw !== 'string') fail('EMPTY', '\u526a\u8d34\u677f\u4e3a\u7a7a\uff0c\u8bf7\u5148\u5728\u7f51\u9875\u70b9\u201c\u590d\u5236\u5230\u526a\u8d34\u677f\u201d');
    var text = raw.trim();
    if (text === '') fail('EMPTY', '\u526a\u8d34\u677f\u4e3a\u7a7a\uff0c\u8bf7\u5148\u5728\u7f51\u9875\u70b9\u201c\u590d\u5236\u5230\u526a\u8d34\u677f\u201d');
    if (text.length > MAX_TEXT) fail('TOO_LONG', '\u66f2\u8c31\u7801\u8d85\u8fc7 ' + MAX_TEXT + ' \u5b57\u7b26\u4e0a\u9650\uff08\u5b9e\u9645 ' + text.length + ' \u5b57\u7b26\uff09\uff0c\u5df2\u62d2\u7edd');

    var parts = text.split(' ');
    if (parts[0] !== 'SI1') fail('NOT_SI1', '\u4e0d\u662f SI1 \u5bfc\u5165\u7801\uff08\u5e94\u4ee5 SI1 \u5f00\u5934\uff09');
    if (parts.length < 2) fail('FIELDS', '\u5b57\u6bb5\u6570\u91cf\u4e0d\u8db3\uff1a\u9700\u8981 7 \u4e2a\u5b57\u6bb5\uff0c\u5b9e\u9645 1 \u4e2a');
    if (parts[1] !== 'MU1') fail('NOT_MU1', '\u8fd9\u662f\u522b\u7684\u5bfc\u5165\u7801\uff0c\u4e0d\u662f\u97f3\u4e50\u66f2\u8c31');
    if (parts.length !== 7) {
      if (parts.length < 7) fail('FIELDS', '\u5b57\u6bb5\u6570\u91cf\u4e0d\u8db3\uff1a\u9700\u8981 7 \u4e2a\u5b57\u6bb5\uff0c\u5b9e\u9645 ' + parts.length + ' \u4e2a');
      fail('FIELDS', '\u5b57\u6bb5\u6570\u91cf\u8fc7\u591a\uff1a\u9700\u8981 7 \u4e2a\u5b57\u6bb5\uff0c\u5b9e\u9645 ' + parts.length + '\uff08\u5b57\u6bb5\u95f4\u53ea\u80fd\u6709\u4e00\u4e2a ASCII \u7a7a\u683c\uff09');
    }
    var nameB64 = parts[2], bpmStr = parts[3], tcStr = parts[4], payloadB64 = parts[5], crcStr = parts[6];

    // Step 3: field format
    if (nameB64 === '') fail('FORMAT', '\u7b2c 3 \u4e2a\u5b57\u6bb5 nameB64 \u4e3a\u7a7a');
    var nameBytes;
    try { nameBytes = b64urlDecodeStrict(nameB64); } catch (e) {
      fail('FORMAT', '\u7b2c 3 \u4e2a\u5b57\u6bb5 nameB64 \u4e0d\u662f\u5408\u6cd5\u7684\u65e0 padding base64url\uff08' + e + '\uff09');
    }
    var name = utf8DecodeStrict(nameBytes);
    var nameChars = charCount(name);
    if (nameChars < 1 || nameChars > NAME_MAX_CHARS) fail('FORMAT', '\u7b2c 3 \u4e2a\u5b57\u6bb5 nameB64 \u89e3\u7801\u540e\u6b4c\u540d\u957f\u5ea6\u5fc5\u987b\u4e3a 1~' + NAME_MAX_CHARS + ' \u5b57\uff08\u5b9e\u9645 ' + nameChars + ' \u5b57\uff09');
    if (nameBytes.length > NAME_MAX_BYTES) fail('FORMAT', '\u7b2c 3 \u4e2a\u5b57\u6bb5 nameB64 \u89e3\u7801\u540e\u6b4c\u540d UTF-8 \u8d85\u8fc7 ' + NAME_MAX_BYTES + ' \u5b57\u8282\uff08\u5b9e\u9645 ' + nameBytes.length + ' \u5b57\u8282\uff09');

    if (!/^[0-9]{3}$/.test(bpmStr)) fail('FORMAT', '\u7b2c 4 \u4e2a\u5b57\u6bb5 bpm \u5fc5\u987b\u662f 3 \u4f4d\u5341\u8fdb\u5236\u6574\u6570\uff08\u5b9e\u9645\u201c' + bpmStr + '\u201d\uff09');
    if (!/^[0-9]$/.test(tcStr)) fail('FORMAT', '\u7b2c 5 \u4e2a\u5b57\u6bb5 trackCount \u5fc5\u987b\u662f 1 \u4f4d\u5341\u8fdb\u5236\u6574\u6570\uff08\u5b9e\u9645\u201c' + tcStr + '\u201d\uff09');

    if (payloadB64 === '') fail('FORMAT', '\u7b2c 6 \u4e2a\u5b57\u6bb5 payloadB64 \u4e3a\u7a7a');
    var payload;
    try { payload = b64urlDecodeStrict(payloadB64); } catch (e) {
      fail('FORMAT', '\u7b2c 6 \u4e2a\u5b57\u6bb5 payloadB64 \u4e0d\u662f\u5408\u6cd5\u7684\u65e0 padding base64url\uff08' + e + '\uff09');
    }
    if (!/^[0-9A-F]{8}$/.test(crcStr)) fail('FORMAT', '\u7b2c 7 \u4e2a\u5b57\u6bb5 crc8 \u5fc5\u987b\u662f 8 \u4f4d\u5927\u5199\u5341\u516d\u8fdb\u5236\uff08\u5b9e\u9645\u201c' + crcStr + '\u201d\uff09');

    // Step 4: ranges
    var bpm = parseInt(bpmStr, 10);
    if (bpm < MIN_BPM || bpm > MAX_BPM) fail('RANGE', '\u7b2c 4 \u4e2a\u5b57\u6bb5 bpm=' + bpm + ' \u8d85\u51fa\u8303\u56f4\uff08' + pad3(MIN_BPM) + '~' + MAX_BPM + '\uff09');
    var trackCount = parseInt(tcStr, 10);
    if (trackCount < 1 || trackCount > MAX_TRACKS) fail('RANGE', '\u7b2c 5 \u4e2a\u5b57\u6bb5 trackCount=' + trackCount + ' \u8d85\u51fa\u8303\u56f4\uff081~' + MAX_TRACKS + '\uff09');

    // Step 5: crc8
    var crcInput = parts[0] + ' ' + parts[1] + ' ' + nameB64 + ' ' + bpmStr + ' ' + tcStr + ' ' + payloadB64;
    var expectCrc = hex8(crc32(crcInput));
    if (crcStr !== expectCrc) {
      fail('CRC', '\u6821\u9a8c\u5931\u8d25\uff1acrc8 \u4e0d\u5339\u914d\uff08\u671f\u671b ' + expectCrc + '\uff0c\u5b9e\u9645 ' + crcStr + '\uff09\uff0c\u7801\u53ef\u80fd\u88ab\u6539\u52a8\u6216\u590d\u5236\u4e0d\u5b8c\u6574');
    }

    // Step 6: payload length & version
    if (payload.length < 3) fail('PAYLOAD_SIZE', 'payload \u89e3\u7801\u540e\u4ec5 ' + payload.length + ' \u5b57\u8282\uff0c\u4e0d\u8db3 3 \u5b57\u8282\u5934\u90e8');
    if (payload.length > MAX_PAYLOAD) fail('PAYLOAD_SIZE', 'payload \u89e3\u7801\u540e ' + payload.length + ' \u5b57\u8282\uff0c\u8d85\u8fc7 ' + MAX_PAYLOAD + ' \u5b57\u8282\u4e0a\u9650');
    if (payload[0] !== VERSION) fail('VERSION', 'payload \u7248\u672c\u4e0d\u652f\u6301\uff1a0x' + hex2(payload[0]) + '\uff08\u4ec5\u652f\u6301 0x01\uff09');
    if (payload[1] !== 0) fail('VERSION', 'payload \u4fdd\u7559\u5b57\u8282\u5fc5\u987b\u4e3a 0x00\uff08\u5b9e\u9645 0x' + hex2(payload[1]) + '\uff09');

    // Step 7: track count consistency
    if (payload[2] !== trackCount) fail('TRACK_MISMATCH', '\u6587\u672c\u8f68\u6570 ' + trackCount + ' \u4e0e\u66f2\u8c31\u6570\u636e\u8f68\u6570 ' + payload[2] + ' \u4e0d\u4e00\u81f4');

    // Step 8: tracks & notes
    var pos = 3, end = payload.length, totalNotes = 0, tracks = [];
    var prevGrid = [], maxGrid = 0, firstGrid = null;
    for (var t = 0; t < trackCount; t++) {
      if (pos >= end) fail('TRACK', '\u7b2c ' + (t + 1) + ' \u8f68\u6570\u636e\u7f3a\u5931\uff1apayload \u5df2\u5728\u7b2c ' + pos + ' \u5b57\u8282\u5904\u7ed3\u675f');
      var inst = payload[pos++];
      if (inst >= INSTRUMENTS.length) fail('TRACK', '\u7b2c ' + (t + 1) + ' \u8f68\u4e50\u5668 id=' + inst + ' \u8d85\u51fa\u8303\u56f4\uff080~' + (INSTRUMENTS.length - 1) + '\uff09');
      if (pos + 2 > end) fail('TRACK', '\u7b2c ' + (t + 1) + ' \u8f68 noteCount \u88ab\u622a\u65ad');
      var noteCount = (payload[pos] << 8) | payload[pos + 1];
      pos += 2;
      if (noteCount < 1 || noteCount > MAX_NOTES_PER_TRACK) fail('TRACK', '\u7b2c ' + (t + 1) + ' \u8f68 noteCount=' + noteCount + ' \u8d85\u51fa\u8303\u56f4\uff081~' + MAX_NOTES_PER_TRACK + '\uff09');
      if (totalNotes + noteCount > MAX_TOTAL_NOTES) fail('TRACK', '\u5168\u66f2\u603b\u97f3\u7b26\u6570\u8d85\u8fc7 ' + MAX_TOTAL_NOTES + '\uff08\u7b2c ' + (t + 1) + ' \u8f68\u540e\u5c06\u8fbe ' + (totalNotes + noteCount) + '\uff09');
      var notes = [], grid = 0;
      for (var i = 0; i < noteCount; i++) {
        var where = '\u7b2c ' + (t + 1) + ' \u8f68\u7b2c ' + (i + 1) + ' \u4e2a\u97f3\u7b26';
        // LEB128
        var value = 0, shift = 0, done = false, bytesUsed = 0;
        while (bytesUsed < 5 && pos < end) {
          var b = payload[pos++]; bytesUsed++;
          value += (b & 0x7F) * Math.pow(2, 7 * (bytesUsed - 1));
          if (!(b & 0x80)) {
            if (bytesUsed > 1 && b === 0) fail('NOTE', where + '\uff1adeltaGrid \u7684 LEB128 \u975e\u6700\u77ed\u89c4\u8303\u7f16\u7801');
            done = true;
            break;
          }
        }
        if (!done) {
          if (bytesUsed >= 5) fail('NOTE', where + '\uff1adeltaGrid \u7684 LEB128 \u8d85\u8fc7 5 \u5b57\u8282');
          fail('NOTE', where + '\uff1adeltaGrid \u7684 LEB128 \u88ab\u622a\u65ad');
        }
        if (value > 0xFFFFFFFF) fail('NOTE', where + '\uff1adeltaGrid=' + value + ' \u8d85\u51fa 0xFFFFFFFF');
        grid += value;
        if (pos >= end) fail('NOTE', where + '\uff1apitch \u5b57\u8282\u7f3a\u5931\uff08payload \u88ab\u622a\u65ad\uff09');
        var pitch = payload[pos++];
        if (pitch > 24) fail('NOTE', where + '\uff1apitch=' + pitch + ' \u8d85\u51fa\u8303\u56f4\uff080~24\uff09');
        notes.push({ grid: grid, pitch: pitch });
        if (grid > maxGrid) maxGrid = grid;
        if (firstGrid === null) firstGrid = grid;
      }
      totalNotes += noteCount;
      tracks.push({ instrument: inst, notes: notes });
    }
    if (pos !== end) fail('TRACK', 'payload \u672b\u5c3e\u6709\u591a\u4f59\u5b57\u8282\uff1a\u4ece\u7b2c ' + (pos + 1) + ' \u5b57\u8282\u8d77\u591a\u51fa ' + (end - pos) + ' \u5b57\u8282');

    return {
      name: name, bpm: bpm, trackCount: trackCount, tracks: tracks,
      noteCount: totalNotes, maxGrid: maxGrid, firstGrid: firstGrid === null ? 0 : firstGrid,
      durationSec: (maxGrid + 1) * 60 / bpm / 16,
      payloadBytes: payload.length, textLength: text.length
    };
  }

  function pad3(n) { return (n < 100 ? (n < 10 ? '00' : '0') : '') + n; }
  function hex2(n) { return (n < 16 ? '0' : '') + n.toString(16).toUpperCase(); }

  // ---------------------------------------------------------------- common score finalization
  function secToGrid(sec, bpm) {
    var x = sec * bpm / 60 * 16;
    return x <= 0 ? 0 : Math.floor(x + 0.5);
  }

  function instName(id) { return INSTRUMENTS[id]; }

  function betterNote(a, b) {
    // true if a wins over b for the same (grid, instrument)
    if (!b) return true;
    if (a.velocity !== b.velocity) return a.velocity > b.velocity;
    if (a.pitch !== b.pitch) return a.pitch > b.pitch;
    return a.order < b.order;
  }

  /**
   * notes: [{grid, pitch, velocity, instrument, order}] (same-pitch gap already applied)
   * returns {tracks, stats, maxGrid, noteCount, durationSec, bpm}
   */
  function finalizeScore(notes, bpm) {
    var totalIn = notes.length;
    if (totalIn === 0) fail('EMPTY_SCORE', '\u6ca1\u6709\u8bc6\u522b\u5230\u4efb\u4f55\u97f3\u7b26');
    // 1) arbitration per (instrument, grid, pitch): only true duplicates collapse.
    // Same grid + same instrument + different pitch is a real chord and is representable
    // by the payload (deltaGrid = 0), so it must be kept.
    var best = {};
    for (var i = 0; i < totalIn; i++) {
      var n = notes[i];
      var key = n.instrument + '|' + n.grid + '|' + n.pitch;
      if (!best[key] || betterNote(n, best[key])) best[key] = n;
    }
    var kept = Object.keys(best).map(function (k) { return best[k]; });
    var droppedByArbitration = totalIn - kept.length;
    if (kept.length > MAX_TOTAL_NOTES) {
      fail('TOO_MANY_NOTES', '\u5168\u66f2\u603b\u97f3\u7b26\u6570 ' + kept.length + ' \u8d85\u8fc7 ' + MAX_TOTAL_NOTES + ' \u4e0a\u9650\uff0c\u4e0d\u81ea\u52a8\u622a\u65ad');
    }
    // 2) group by instrument
    var byInst = {};
    for (var j = 0; j < kept.length; j++) {
      var kn = kept[j];
      (byInst[kn.instrument] = byInst[kn.instrument] || []).push(kn);
    }
    var instIds = Object.keys(byInst).map(Number).sort(function (a, b) { return a - b; });
    // 3) split into chunks <= 4096
    var tracks = [];
    for (var a = 0; a < instIds.length; a++) {
      var id = instIds[a];
      var arr = byInst[id].sort(function (x, y) { return x.grid - y.grid || x.pitch - y.pitch || x.order - y.order; });
      var chunkIdx = 0;
      for (var s = 0; s < arr.length; s += MAX_NOTES_PER_TRACK) {
        var chunk = arr.slice(s, s + MAX_NOTES_PER_TRACK).map(function (q) { return { grid: q.grid, pitch: q.pitch }; });
        tracks.push({ instrument: id, notes: chunk, splitIndex: chunkIdx++ });
      }
    }
    // 4) max 9 tracks
    var droppedTracks = 0, droppedNotes = 0;
    if (tracks.length > MAX_TRACKS) {
      var ranked = tracks.slice().sort(function (x, y) {
        return (y.notes.length - x.notes.length) || (x.instrument - y.instrument) || (x.splitIndex - y.splitIndex);
      });
      var keepSet = {};
      for (var r = 0; r < MAX_TRACKS; r++) keepSet[tracks.indexOf(ranked[r])] = true;
      var keptTracks = [];
      for (var q = 0; q < tracks.length; q++) {
        if (keepSet[q]) keptTracks.push(tracks[q]);
        else { droppedTracks++; droppedNotes += tracks[q].notes.length; }
      }
      tracks = keptTracks;
    }
    tracks.sort(function (x, y) { return (x.instrument - y.instrument) || (x.splitIndex - y.splitIndex); });
    var outTracks = tracks.map(function (t) { return { instrument: t.instrument, notes: t.notes }; });
    var noteCount = 0, maxGrid = 0;
    for (var m = 0; m < outTracks.length; m++) {
      noteCount += outTracks[m].notes.length;
      var last = outTracks[m].notes[outTracks[m].notes.length - 1];
      if (last && last.grid > maxGrid) maxGrid = last.grid;
    }
    return {
      bpm: bpm,
      tracks: outTracks,
      noteCount: noteCount,
      maxGrid: maxGrid,
      durationSec: (maxGrid + 1) * 60 / bpm / 16,
      stats: {
        inputNotes: totalIn,
        keptNotes: kept.length,
        noteCount: noteCount,
        droppedByArbitration: droppedByArbitration,
        droppedTracks: droppedTracks,
        droppedNotes: droppedNotes,
        trackCount: outTracks.length
      }
    };
  }

  // ---------------------------------------------------------------- MIDI (SMF) parser
  function MidiError(message) {
    this.name = 'MidiError';
    this.message = message;
  }
  MidiError.prototype = Object.create(Error.prototype);
  MidiError.prototype.constructor = MidiError;
  function midiFail(msg) { throw new MidiError(msg); }

  function fourCC(bytes, off) {
    return String.fromCharCode(bytes[off], bytes[off + 1], bytes[off + 2], bytes[off + 3]);
  }

  function parseMidi(input) {
    var bytes = (input instanceof Uint8Array) ? input : new Uint8Array(input);
    if (bytes.length < 4) midiFail('\u4e0d\u662f\u6709\u6548\u7684 MIDI \u6587\u4ef6\uff08\u6587\u4ef6\u8fc7\u77ed\uff09');
    var magic = fourCC(bytes, 0);
    if (magic === 'M2UQ' || magic === 'MI2U') midiFail('\u4e0d\u652f\u6301 MIDI 2.0\uff08UMP\uff09\u6587\u4ef6\uff0c\u8bf7\u5bfc\u51fa\u4e3a SMF\uff08.mid\uff09');
    if (magic === 'RIFF') {
      if (bytes.length < 12 || fourCC(bytes, 8) !== 'RMID') midiFail('\u4e0d\u662f\u6709\u6548\u7684 RMI \u6587\u4ef6\uff08\u7f3a\u5c11 RMID\uff09');
      var riffEnd = Math.min(bytes.length, 8 + readU32LE(bytes, 4));
      var found = null, p = 12;
      while (p + 8 <= riffEnd) {
        var cid = fourCC(bytes, p), csz = readU32LE(bytes, p + 4);
        var cs = p + 8, ce = Math.min(riffEnd, cs + csz);
        if (cid === 'data') {
          if (ce - cs >= 4 && fourCC(bytes, cs) === 'MThd') { found = bytes.subarray(cs, ce); break; }
          for (var q = cs; q + 4 <= ce; q++) {
            if (bytes[q] === 0x4D && bytes[q + 1] === 0x54 && bytes[q + 2] === 0x68 && bytes[q + 3] === 0x64) {
              found = bytes.subarray(q, ce); break;
            }
          }
          if (found) break;
        }
        p = cs + csz + (csz & 1);
      }
      if (!found) midiFail('RMI \u6587\u4ef6\u4e2d\u672a\u627e\u5230 MIDI \u6570\u636e\uff08data/MThd\uff09');
      bytes = found;
      if (bytes.length >= 4 && (fourCC(bytes, 0) === 'M2UQ' || fourCC(bytes, 0) === 'MI2U')) midiFail('\u4e0d\u652f\u6301 MIDI 2.0\uff08UMP\uff09\u6587\u4ef6\uff0c\u8bf7\u5bfc\u51fa\u4e3a SMF\uff08.mid\uff09');
    } else if (magic !== 'MThd') {
      midiFail('\u4e0d\u662f\u6709\u6548\u7684 MIDI \u6587\u4ef6\uff08\u7f3a\u5c11 MThd \u5934\uff09');
    }
    if (bytes.length < 14 || fourCC(bytes, 0) !== 'MThd') midiFail('MIDI \u6587\u4ef6\u5934\u4e0d\u5b8c\u6574');
    var hdrLen = readU32BE(bytes, 4);
    if (hdrLen < 6 || 8 + hdrLen > bytes.length) midiFail('MThd \u5934\u957f\u5ea6\u975e\u6cd5');
    var format = readU16BE(bytes, 8);
    var ntrks = readU16BE(bytes, 10);
    var division = readU16BE(bytes, 12);
    if (format > 2) midiFail('\u4e0d\u652f\u6301\u7684 SMF \u683c\u5f0f\uff1a' + format + '\uff08\u4ec5\u652f\u6301 Format 0/1/2\uff09');
    if (ntrks < 1) midiFail('MIDI \u6587\u4ef6\u6ca1\u6709\u4efb\u4f55\u8f68\uff08ntrks=0\uff09');
    if (division === 0) midiFail('MIDI \u65f6\u95f4\u57fa\u51c6\u975e\u6cd5\uff08division=0\uff09');

    var smpte = (division & 0x8000) !== 0;
    var ppq = 0, ticksPerSecond = 0;
    if (smpte) {
      var fpsByte = division >> 8;
      var fps;
      if (fpsByte === 0xE8) fps = 24; else if (fpsByte === 0xE7) fps = 25;
      else if (fpsByte === 0xE3) fps = 30000 / 1001; else if (fpsByte === 0xE2) fps = 30;
      else midiFail('MIDI SMPTE \u5e27\u7387\u4e0d\u652f\u6301\uff1a0x' + hex2(fpsByte));
      var tpf = division & 0xFF;
      if (tpf === 0) midiFail('MIDI SMPTE ticksPerFrame=0 \u975e\u6cd5');
      ticksPerSecond = fps * tpf;
    } else {
      ppq = division;
      if (ppq <= 0) midiFail('MIDI PPQ \u975e\u6cd5');
    }

    var pos = 8 + hdrLen;
    var trackChunks = [];
    for (var ti = 0; ti < ntrks; ti++) {
      if (pos + 8 > bytes.length) midiFail('\u7b2c ' + (ti + 1) + ' \u4e2a\u8f68\u5757\u5934\u4e0d\u5b8c\u6574\uff08\u9700\u8981 ' + ntrks + ' \u8f68\uff0c\u5b9e\u9645\u53ea\u6709 ' + ti + ' \u8f68\uff09');
      var id = fourCC(bytes, pos);
      var len = readU32BE(bytes, pos + 4);
      var start = pos + 8;
      if (start + len > bytes.length) midiFail('\u7b2c ' + (ti + 1) + ' \u4e2a\u8f68\u5757\u6570\u636e\u88ab\u622a\u65ad');
      if (id !== 'MTrk') midiFail('\u7b2c ' + (ti + 1) + ' \u4e2a\u5757\u4e0d\u662f MTrk\uff08\u5b9e\u9645 ' + id + '\uff09');
      trackChunks.push(bytes.subarray(start, start + len));
      pos = start + len;
    }

    var programs = new Array(16).fill(0);
    var rawNotes = [], tempos = [];
    var state = { noteSeq: 0 };
    for (var t = 0; t < trackChunks.length; t++) {
      parseTrack(trackChunks[t], t, programs, rawNotes, tempos, smpte, state);
    }
    // stable order within same track/event-seq: keep insertion order via index property
    rawNotes.forEach(function (n, idx) { n.seq = idx; });
    return {
      format: format, ntrks: ntrks, ppq: ppq, smpte: smpte, ticksPerSecond: ticksPerSecond,
      tempos: tempos, notes: rawNotes, sequence: state.noteSeq
    };
  }

  function readU16BE(b, o) { return (b[o] << 8) | b[o + 1]; }
  function readU32BE(b, o) { return ((b[o] * 0x1000000) + (b[o + 1] << 16) + (b[o + 2] << 8) + b[o + 3]) >>> 0; }
  function readU32LE(b, o) { return (b[o] + (b[o + 1] << 8) + (b[o + 2] << 16) + b[o + 3] * 0x1000000) >>> 0; }

  function readVLQ(buf, pos, where) {
    var value = 0, bytesUsed = 0;
    while (true) {
      if (pos >= buf.length) midiFail(where + '\uff1a\u53d8\u957f\u6574\u6570\u88ab\u622a\u65ad');
      var b = buf[pos++]; bytesUsed++;
      if (bytesUsed > 4) midiFail(where + '\uff1a\u53d8\u957f\u6574\u6570\u8d85\u8fc7 4 \u5b57\u8282');
      value = value * 128 + (b & 0x7F);
      if (!(b & 0x80)) break;
    }
    return [value, pos];
  }

  function parseTrack(buf, trackIndex, programs, rawNotes, tempos, smpte, state) {
    var pos = 0, tick = 0, running = 0, ended = false, localSeq = 0;
    var where = '\u7b2c ' + (trackIndex + 1) + ' \u8f68';
    var open = {}; // ch|pitch -> FIFO array
    function keyOf(ch, pitch) { return ch + '|' + pitch; }
    function closeNote(ch, pitch, endTick) {
      var k = keyOf(ch, pitch);
      var q = open[k];
      if (!q || q.length === 0) return false; // stray note-off: ignore
      var on = q.shift();
      if (endTick < on.startTick) endTick = on.startTick;
      rawNotes.push({
        track: trackIndex, channel: ch, pitch: pitch, velocity: on.velocity, program: on.program,
        isDrum: ch === 9, startTick: on.startTick, endTick: endTick, seq: on.seq
      });
      return true;
    }
    while (pos < buf.length) {
      var d = readVLQ(buf, pos, where); tick += d[0]; pos = d[1];
      if (pos >= buf.length) break;
      var status = buf[pos];
      if (status & 0x80) {
        pos++;
        if (status < 0xF0) { running = status; }
        else if (status === 0xFF || status === 0xF0 || status === 0xF7) { running = 0; }
      } else {
        if (!running) midiFail(where + '\uff1a\u51fa\u73b0\u65e0\u6548\u7684 running status');
        status = running;
      }
      if (status === 0xFF) {
        if (pos >= buf.length) midiFail(where + '\uff1ameta \u4e8b\u4ef6\u88ab\u622a\u65ad');
        var mtype = buf[pos++];
        var ml = readVLQ(buf, pos, where); pos = ml[1];
        if (pos + ml[0] > buf.length) midiFail(where + '\uff1ameta \u4e8b\u4ef6\u6570\u636e\u88ab\u622a\u65ad');
        if (mtype === 0x51) {
          if (ml[0] !== 3) midiFail(where + '\uff1atempo \u4e8b\u4ef6\u957f\u5ea6\u5fc5\u987b\u4e3a 3');
          var us = (buf[pos] << 16) | (buf[pos + 1] << 8) | buf[pos + 2];
          if (us === 0) midiFail(where + '\uff1atempo \u4e3a 0 \u975e\u6cd5');
          tempos.push({ tick: tick, us: us, track: trackIndex, seq: localSeq++ });
        } else if (mtype === 0x2F) {
          ended = true; pos += ml[0]; break;
        }
        pos += ml[0];
      } else if (status === 0xF0 || status === 0xF7) {
        var sl = readVLQ(buf, pos, where); pos = sl[1];
        if (pos + sl[0] > buf.length) midiFail(where + '\uff1asysex \u6570\u636e\u88ab\u622a\u65ad');
        pos += sl[0];
      } else if (status >= 0xF1 && status <= 0xFE) {
        midiFail(where + '\uff1a\u4e0d\u652f\u6301\u7684\u72b6\u6001\u5b57\u8282 0x' + hex2(status));
      } else {
        var type = status & 0xF0, ch = status & 0x0F;
        var need = (type === 0xC0 || type === 0xD0) ? 1 : 2;
        if (pos + need > buf.length) midiFail(where + '\uff1a\u901a\u9053\u4e8b\u4ef6\u6570\u636e\u88ab\u622a\u65ad');
        var d1 = buf[pos], d2 = need === 2 ? buf[pos + 1] : 0;
        if (d1 > 127 || (need === 2 && d2 > 127)) midiFail(where + '\uff1a\u901a\u9053\u4e8b\u4ef6\u6570\u636e\u5b57\u8282\u975e\u6cd5');
        pos += need;
        if (type === 0x90 && d2 > 0) {
          var k = keyOf(ch, d1);
          (open[k] = open[k] || []).push({ startTick: tick, velocity: d2, program: programs[ch], seq: state.noteSeq++ });
        } else if (type === 0x80 || (type === 0x90 && d2 === 0)) {
          closeNote(ch, d1, tick);
        } else if (type === 0xC0) {
          programs[ch] = d1;
        }
        // 0xA0 aftertouch, 0xB0 control change/pedal, 0xE0 pitch bend: skipped
      }
    }
    // close unclosed notes at track end
    var ks = Object.keys(open);
    for (var i = 0; i < ks.length; i++) {
      var arr = open[ks[i]];
      for (var j = 0; j < arr.length; j++) {
        var on = arr[j];
        var parts = ks[i].split('|');
        rawNotes.push({
          track: trackIndex, channel: parseInt(parts[0], 10), pitch: parseInt(parts[1], 10),
          velocity: on.velocity, program: on.program, isDrum: parseInt(parts[0], 10) === 9,
          startTick: on.startTick, endTick: tick, seq: on.seq
        });
      }
    }
    return tick;
  }

  function buildTempoConverter(ppq, tempoEvents) {
    var evs = tempoEvents.slice().sort(function (a, b) { return (a.tick - b.tick) || (a.track - b.track) || (a.seq - b.seq); });
    var uniq = [];
    for (var i = 0; i < evs.length; i++) {
      if (uniq.length && uniq[uniq.length - 1].tick === evs[i].tick) uniq[uniq.length - 1] = { tick: evs[i].tick, us: evs[i].us };
      else uniq.push({ tick: evs[i].tick, us: evs[i].us });
    }
    var anchors = [], curTick = 0, curUs = 500000, curSec = 0;
    for (var j = 0; j < uniq.length; j++) {
      var ev = uniq[j];
      curSec += (ev.tick - curTick) * curUs / 1e6 / ppq;
      curTick = ev.tick; curUs = ev.us;
      anchors.push({ tick: curTick, sec: curSec, us: curUs });
    }
    return function (tick) {
      var a = null;
      for (var k = 0; k < anchors.length; k++) {
        if (anchors[k].tick <= tick) a = anchors[k]; else break;
      }
      if (!a) return tick * 500000 / 1e6 / ppq;
      return a.sec + (tick - a.tick) * a.us / 1e6 / ppq;
    };
  }

  // Returns copy of parsed notes with startSec / endSec
  function attachSeconds(parsed) {
    var conv = null, perTrack = null;
    if (parsed.smpte) {
      conv = function (tick) { return tick / parsed.ticksPerSecond; };
    } else if (parsed.format === 2) {
      perTrack = [];
      var tempsByTrack = {};
      parsed.tempos.forEach(function (e) { (tempsByTrack[e.track] = tempsByTrack[e.track] || []).push(e); });
      for (var t = 0; t < parsed.ntrks; t++) perTrack.push(buildTempoConverter(parsed.ppq, tempsByTrack[t] || []));
    } else {
      conv = buildTempoConverter(parsed.ppq, parsed.tempos);
    }
    return parsed.notes.map(function (n) {
      var c = perTrack ? perTrack[n.track] : conv;
      return {
        track: n.track, channel: n.channel, pitch: n.pitch, velocity: n.velocity, program: n.program,
        isDrum: n.isDrum, startSec: c(n.startTick), endSec: c(n.endTick), seq: n.seq
      };
    });
  }

  function midiToProtoPitch(midiPitch, shift) {
    var p = midiPitch - 60 + shift;
    while (p > 24) p -= 12;
    while (p < 0) p += 12;
    return p;
  }

  /**
   * midiToScore(parsed, options)
   * options: { bpm=120, polyphony='chord'|'melody'|'all', rangeShift=-12|0|12, timbre='gm'|'pitch'|'harp'|'flute'|'bass' }
   */
  function midiToScore(parsed, options) {
    var opt = options || {};
    var bpm = opt.bpm || 120;
    var poly = opt.polyphony || 'chord';
    var shift = opt.rangeShift || 0;
    var timbre = opt.timbre || 'gm';
    if (poly !== 'chord' && poly !== 'melody' && poly !== 'all') fail('OPTION', '\u590d\u97f3\u6a21\u5f0f\u975e\u6cd5\uff1a' + poly);
    if ([0, -12, 12].indexOf(shift) < 0) fail('OPTION', '\u97f3\u57df\u504f\u79fb\u975e\u6cd5\uff1a' + shift);
    if (['gm', 'pitch', 'harp', 'flute', 'bass'].indexOf(timbre) < 0) fail('OPTION', '\u97f3\u8272\u7b56\u7565\u975e\u6cd5\uff1a' + timbre);
    var fixedInst = { harp: 0, flute: 3, bass: 1 };
    var timed = attachSeconds(parsed);
    var order = 0;
    var staged = []; // {grid, pitch, velocity, instrument, order, drum}

    function mapTimbre(program, proto, drum) {
      if (drum) return drumInstrument(program); // program field reused? no: see below
      if (timbre === 'gm') return GM_TO_INST[Math.max(0, Math.min(127, program))];
      if (timbre === 'pitch') return instrumentForPitch(proto);
      return fixedInst[timbre];
    }

    var byChannel = {};
    timed.forEach(function (n) { (byChannel[n.channel] = byChannel[n.channel] || []).push(n); });

    for (var ch = 0; ch < 16; ch++) {
      var list = byChannel[ch];
      if (!list) continue;
      if (ch === 9) {
        list.forEach(function (n) {
          staged.push({ grid: secToGrid(n.startSec, bpm), pitch: 12, velocity: n.velocity || 1, instrument: drumInstrument(n.pitch), order: order++, drum: true, channel: 9 });
        });
        continue;
      }
      // bucket by quantized grid
      var buckets = {};
      list.forEach(function (n) {
        var g = secToGrid(n.startSec, bpm);
        (buckets[g] = buckets[g] || []).push(n);
      });
      var grids = Object.keys(buckets).map(Number).sort(function (a, b) { return a - b; });
      var chNotes = [];
      for (var gi = 0; gi < grids.length; gi++) {
        var g = grids[gi];
        var b = buckets[g].slice().sort(function (a, c) {
          return (c.pitch - a.pitch) || (c.velocity - a.velocity) || (a.seq - c.seq);
        });
        var take = poly === 'melody' ? 1 : (poly === 'chord' ? 3 : b.length);
        for (var j = 0; j < take && j < b.length; j++) {
          var n = b[j];
          var proto = midiToProtoPitch(n.pitch, shift);
          var inst = mapTimbre(n.program, proto, false);
          var ng = g + ((poly === 'chord') ? j : 0);
          chNotes.push({ grid: ng, pitch: proto, velocity: n.velocity || 1, instrument: inst, order: order++, drum: false, channel: ch });
        }
      }
      // same-pitch adjacent notes must be at least 1 grid apart, per (channel, instrument, pitch)
      var groups = {};
      chNotes.forEach(function (x) { var k = x.instrument + '|' + x.pitch; (groups[k] = groups[k] || []).push(x); });
      Object.keys(groups).forEach(function (k) {
        var arr = groups[k].sort(function (a, c) { return (a.grid - c.grid) || (a.order - c.order); });
        var prev = -1;
        for (var i = 0; i < arr.length; i++) {
          if (i > 0 && arr[i].grid <= prev) arr[i].grid = prev + 1;
          prev = arr[i].grid;
        }
      });
      for (var x = 0; x < chNotes.length; x++) staged.push(chNotes[x]);
    }
    if (staged.length === 0) fail('EMPTY_SCORE', 'MIDI \u6587\u4ef6\u4e2d\u6ca1\u6709\u4efb\u4f55\u97f3\u7b26');
    var score = finalizeScore(staged, bpm);
    score.stats.midiNotes = timed.length;
    score.stats.format = parsed.format;
    score.stats.smpte = parsed.smpte;
    return score;
  }

  // ---------------------------------------------------------------- audio melody extraction (11025 Hz mono)
  var AUDIO_FS = 11025, FRAME_LEN = 2048, HOP = 512, YIN_W = 1024;
  var TAU_MIN = 12, TAU_MAX = 78; // ~919 Hz .. 140 Hz
  var YIN_THRESH = 0.15, YIN_UNVOICED = 0.35, OCTAVE_DIP_THRESH = 0.25;
  var RMS_FLOOR = 0.008, RMS_RISE_SPLIT = 1.30, OCTAVE_MERGE_GAP = 0.06;
  // YIN only flips to the new note once roughly half of its window is the new note, while the
  // frame timestamp is the window start -> onsets are systematically early. Compensate by
  // half a YIN window (~46 ms) so quantized grids are not 2~3 grids ahead of the real beat.
  var ONSET_LEAD_SEC = (YIN_W / 2) / AUDIO_FS;
  // Melody/vocal band: band-limit before YIN so bass/kick/cymbal energy does not drag the
  // period estimate around; the band/total energy ratio decides whether a frame is melodic.
  var MELODY_LOW_HZ = 160, MELODY_HIGH_HZ = 1800;
  var MELODY_ENERGY_RATIO = 0.10, MELODY_RMS_FLOOR = 0.35;
  // Spectral-flux onset detection (STFT on the full-band signal: drums do carry note attacks).
  var STFT_WIN = 1024, ONSET_MIN_GAP_SEC = 0.07, ONSET_LOCAL_SEC = 0.30;
  var ONSET_THRESH_MULT = 1.20, ONSET_PEAK_FLOOR = 0.10;
  // Attack estimation window around a pitch-change frame (see ONSET_LEAD_SEC above).
  var ONSET_SNAP_BACK = 0.05, ONSET_SNAP_FWD = 0.14;
  // Auto-BPM comb search range (the SI1 bpm field still accepts 40..300).
  var BPM_MIN_DETECT = 60, BPM_MAX_DETECT = 200, BPM_FINE_STEP = 0.25;

  function highpass150(samples, fs) {
    var fc = 150, q = 0.70710678;
    var w0 = 2 * Math.PI * fc / fs, cosw = Math.cos(w0), alpha = Math.sin(w0) / (2 * q);
    var b0 = (1 + cosw) / 2, b1 = -(1 + cosw), b2 = (1 + cosw) / 2;
    var a0 = 1 + alpha, a1 = -2 * cosw, a2 = 1 - alpha;
    b0 /= a0; b1 /= a0; b2 /= a0; a1 /= a0; a2 /= a0;
    var out = new Float32Array(samples.length);
    var x1 = 0, x2 = 0, y1 = 0, y2 = 0;
    for (var i = 0; i < samples.length; i++) {
      var x0 = samples[i];
      var y0 = b0 * x0 + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
      out[i] = y0;
      x2 = x1; x1 = x0; y2 = y1; y1 = y0;
    }
    return out;
  }

  // RBJ 二阶低通（音高分析前的频带限制；与 page.js 的抗混叠低通分开，互不影响）
  function lowpass2(samples, fs, fc, q) {
    var w0 = 2 * Math.PI * fc / fs, cosw = Math.cos(w0), alpha = Math.sin(w0) / (2 * (q || 0.70710678));
    var b0 = (1 - cosw) / 2, b1 = 1 - cosw, b2 = (1 - cosw) / 2;
    var a0 = 1 + alpha, a1 = -2 * cosw, a2 = 1 - alpha;
    b0 /= a0; b1 /= a0; b2 /= a0; a1 /= a0; a2 /= a0;
    var out = new Float32Array(samples.length);
    var x1 = 0, x2 = 0, y1 = 0, y2 = 0;
    for (var i = 0; i < samples.length; i++) {
      var x0 = samples[i];
      var y0 = b0 * x0 + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
      out[i] = y0;
      x2 = x1; x1 = x0; y2 = y1; y1 = y0;
    }
    return out;
  }

  // 基 2 原地 FFT（长度必须为 2 的幂）
  function fftRadix2(re, im) {
    var n = re.length;
    for (var i = 1, j = 0; i < n; i++) {
      var bit = n >> 1;
      for (; j & bit; bit >>= 1) j ^= bit;
      j ^= bit;
      if (i < j) {
        var tr = re[i]; re[i] = re[j]; re[j] = tr;
        var ti = im[i]; im[i] = im[j]; im[j] = ti;
      }
    }
    for (var len = 2; len <= n; len <<= 1) {
      var ang = -2 * Math.PI / len;
      var halfLen = len >> 1;
      for (var s = 0; s < n; s += len) {
        for (var k = 0; k < halfLen; k++) {
          var wr = Math.cos(ang * k), wi = Math.sin(ang * k);
          var ar = re[s + k], ai = im[s + k];
          var br = re[s + k + halfLen] * wr - im[s + k + halfLen] * wi;
          var bi = re[s + k + halfLen] * wi + im[s + k + halfLen] * wr;
          re[s + k] = ar + br; im[s + k] = ai + bi;
          re[s + k + halfLen] = ar - br; im[s + k + halfLen] = ai - bi;
        }
      }
    }
  }

  // 频谱通量包络：逐帧 log 幅度谱在 160~1800 Hz 的正向增量之和（对噪声更稳、不受整体音量影响）
  function onsetEnvelope(samples, N) {
    var WIN = STFT_WIN, half = WIN >> 1;
    var re = new Float64Array(WIN), im = new Float64Array(WIN), win = new Float64Array(WIN);
    for (var i = 0; i < WIN; i++) win[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / (WIN - 1));
    var kLo = Math.max(1, Math.round(MELODY_LOW_HZ * WIN / AUDIO_FS));
    var kHi = Math.min(half, Math.round(MELODY_HIGH_HZ * WIN / AUDIO_FS));
    var prev = new Float64Array(kHi + 1);
    var flux = [];
    for (var start = 0, fi = 0; start < N; start += HOP, fi++) {
      for (var j = 0; j < WIN; j++) {
        re[j] = ((start + j) < N ? samples[start + j] : 0) * win[j];
        im[j] = 0;
      }
      fftRadix2(re, im);
      var sum = 0;
      for (var k = kLo; k <= kHi; k++) {
        var mag = Math.sqrt(re[k] * re[k] + im[k] * im[k]);
        var lv = Math.log(1 + 20 * mag);
        if (fi > 0) { var d = lv - prev[k]; if (d > 0) sum += d; }
        prev[k] = lv;
      }
      flux.push(sum);
    }
    return flux;
  }

  // 峰值挑选：局部极大 + 自适应阈值 + 最小间隔；用抛物线插值把音头细化到帧内
  function pickOnsets(flux) {
    var n = flux.length, onsets = [];
    if (n < 3) return onsets;
    var maxF = 0;
    for (var i = 0; i < n; i++) if (flux[i] > maxF) maxF = flux[i];
    if (maxF <= 1e-9) return onsets;
    var localWin = Math.max(2, Math.round(ONSET_LOCAL_SEC * AUDIO_FS / HOP));
    var minGap = Math.max(1, Math.round(ONSET_MIN_GAP_SEC * AUDIO_FS / HOP));
    var lastFrame = -1e9;
    for (var f = 1; f < n - 1; f++) {
      var v = flux[f];
      if (v < ONSET_PEAK_FLOOR * maxF || v < flux[f - 1] || v <= flux[f + 1]) continue;
      var lo = Math.max(0, f - localWin), hi = Math.min(n - 1, f + localWin), mean = 0;
      for (var q = lo; q <= hi; q++) mean += flux[q];
      mean /= (hi - lo + 1);
      if (v < mean * ONSET_THRESH_MULT) continue;
      var denom = flux[f - 1] - 2 * v + flux[f + 1];
      var off = denom < -1e-12 ? 0.5 * (flux[f - 1] - flux[f + 1]) / denom : 0;
      if (off < -0.5 || off > 0.5) off = 0;
      // STFT 帧的时间戳按窗中心计：音头位于窗内，加半个窗长才能落在真实击键时刻上
      var t = (f + off) * HOP / AUDIO_FS + 0.5 * STFT_WIN / AUDIO_FS;
      if (f - lastFrame < minGap) {
        if (onsets.length && v > onsets[onsets.length - 1].strength) {
          onsets[onsets.length - 1] = { t: t, strength: v, frame: f };
        }
        continue;
      }
      onsets.push({ t: t, strength: v, frame: f });
      lastFrame = f;
    }
    return onsets;
  }

  // 自动 BPM：对通量包络做自相关（60~200 BPM 内逐 0.25 步长搜索），再用"120 附近"的先验
  // 抑制倍/半速误判。SI1 的 bpm 只影响网格分辨率（播放时按同一 bpm 反算时间），
  // 所以 ±2~3 BPM 的估计误差不会造成整曲漂移。
  function detectTempo(flux) {
    var n = flux.length;
    if (n < 8) return null;
    var fps = AUDIO_FS / HOP;
    var mean = 0;
    for (var i = 0; i < n; i++) mean += flux[i];
    mean /= n;
    var env = new Float64Array(n), var0 = 0;
    for (var i2 = 0; i2 < n; i2++) { env[i2] = flux[i2] - mean; var0 += env[i2] * env[i2]; }
    var0 /= n;
    if (var0 <= 1e-12) return null;
    function acf(lagFrames) {
      var L = Math.floor(lagFrames), fr = lagFrames - L;
      if (L < 1 || L + 1 >= n) return 0;
      var s = 0, c = 0;
      for (var i = 0; i + L + 1 < n; i++) {
        var b = env[i + L] * (1 - fr) + env[i + L + 1] * fr;
        s += env[i] * b; c++;
      }
      return c > 0 ? s / (c * var0) : 0;
    }
    var best = null;
    for (var bpm = BPM_MIN_DETECT; bpm <= BPM_MAX_DETECT + 1e-9; bpm += BPM_FINE_STEP) {
      var r = acf(60 / bpm * fps);
      var prior = Math.exp(-0.5 * Math.pow(Math.log(bpm / 120) / Math.LN2 / 0.85, 2));
      var sc = r * (0.55 + 0.45 * prior);
      if (!best || sc > best.score) best = { bpm: bpm, score: sc, acf: r };
    }
    return best;
  }

  function yinFrame(x, off, n, out) {
    var W = YIN_W, maxTau = TAU_MAX;
    var limit = Math.min(W, n || W);
    var d = out.d, dp = out.dp;
    for (var tau = 1; tau <= maxTau; tau++) {
      var sum = 0;
      for (var j = 0; j < limit; j++) {
        var diff = x[off + j] - x[off + j + tau];
        sum += diff * diff;
      }
      d[tau] = sum;
    }
    // CMND
    dp[0] = 1;
    var running = 0;
    for (var t = 1; t <= maxTau; t++) {
      running += d[t];
      dp[t] = running > 1e-12 ? d[t] * t / running : 1;
    }
    var tau = -1;
    for (var k = TAU_MIN; k <= maxTau; k++) {
      if (dp[k] < YIN_THRESH) {
        tau = k;
        while (tau + 1 <= maxTau && dp[tau + 1] < dp[tau]) tau++;
        break;
      }
    }
    if (tau < 0) {
      var best = TAU_MIN;
      for (var k2 = TAU_MIN + 1; k2 <= maxTau; k2++) if (dp[k2] < dp[best]) best = k2;
      if (dp[best] > YIN_UNVOICED) return null;
      tau = best;
    }
    function refine(t) {
      if (t < TAU_MIN || t >= maxTau) return t;
      var denom = dp[t - 1] - 2 * dp[t] + dp[t + 1];
      if (denom > 1e-12) {
        var delta = 0.5 * (dp[t - 1] - dp[t + 1]) / denom;
        if (delta > -1 && delta < 1) return t + delta;
      }
      return t;
    }
    var tauRef = refine(tau);
    // octave bias: if half period is also a dip, lift an octave
    var half = tauRef / 2;
    var hc = Math.round(half);
    if (half >= TAU_MIN) {
      var hbest = -1, hval = 1e9;
      for (var hk = Math.max(TAU_MIN, hc - 1); hk <= Math.min(maxTau, hc + 1); hk++) {
        if (dp[hk] < hval) { hval = dp[hk]; hbest = hk; }
      }
      if (hbest >= 0 && hval < OCTAVE_DIP_THRESH) tauRef = refine(hbest);
    }
    var f = AUDIO_FS / tauRef;
    var midi = 69 + 12 * Math.log(f / 440) / Math.LN2;
    if (midi < 12 || midi > 120) return null;
    return { midi: midi, freq: f, tau: tauRef, cmnd: dp[Math.min(maxTau, Math.round(tau))] };
  }

  function cleanseOctaves(notes) {
    // ① overlapping notes an octave apart: keep the higher one
    var eps = 1e-9, changed = true;
    while (changed) {
      changed = false;
      notes.sort(function (a, b) { return (a.startSec - b.startSec) || (b.midi - a.midi); });
      outer:
      for (var i = 0; i < notes.length; i++) {
        for (var j = i + 1; j < notes.length; j++) {
          if (notes[j].startSec >= notes[i].endSec - eps) break;
          if (notes[i].startSec < notes[j].endSec - eps && Math.abs(notes[i].midi - notes[j].midi) === 12) {
            var dropIdx = notes[i].midi < notes[j].midi ? i : j;
            notes.splice(dropIdx, 1);
            changed = true;
            break outer;
          }
        }
      }
    }
    // ② adjacent octave fragments merge, keep the higher pitch
    notes.sort(function (a, b) { return (a.startSec - b.startSec) || (b.midi - a.midi); });
    var merged = [];
    for (var k = 0; k < notes.length; k++) {
      var cur = notes[k];
      var last = merged.length ? merged[merged.length - 1] : null;
      if (last && (cur.startSec - last.endSec) <= OCTAVE_MERGE_GAP + eps && Math.abs(cur.midi - last.midi) === 12) {
        last.endSec = Math.max(last.endSec, cur.endSec);
        last.midi = Math.max(last.midi, cur.midi);
        last.rmsMax = Math.max(last.rmsMax, cur.rmsMax);
      } else {
        merged.push({ startSec: cur.startSec, endSec: cur.endSec, midi: cur.midi, rmsMax: cur.rmsMax, snapped: !!cur.snapped });
      }
    }
    // ③ fold into the modal octave band
    if (merged.length) {
      var counts = {}, sortedMidi = merged.map(function (n) { return n.midi; }).sort(function (a, b) { return a - b; });
      var median = sortedMidi[Math.floor(sortedMidi.length / 2)];
      var maxCount = 0;
      merged.forEach(function (n) { var b = Math.floor(n.midi / 12); counts[b] = (counts[b] || 0) + 1; if (counts[b] > maxCount) maxCount = counts[b]; });
      var bands = Object.keys(counts).map(Number).filter(function (b) { return counts[b] === maxCount; });
      bands.sort(function (a, b) {
        var da = Math.abs((a * 12 + 5.5) - median), db = Math.abs((b * 12 + 5.5) - median);
        return (da - db) || (a - b);
      });
      var modeBand = bands[0], lo = modeBand * 12, hi = lo + 11;
      merged.forEach(function (n) {
        while (n.midi < lo) n.midi += 12;
        while (n.midi > hi) n.midi -= 12;
      });
    }
    return merged;
  }

  /**
   * audioSignalToScore(samples, sampleRate, options)
   * samples: Float32Array mono; sampleRate must be 11025.
   * options: { bpm=120, bpmAuto=false }
   */
  function audioSignalToScore(samples, sampleRate, options) {
    if (sampleRate !== AUDIO_FS) fail('AUDIO', '\u97f3\u9891\u8def\u5f84\u8981\u6c42 11025Hz \u5355\u58f0\u9053\u8f93\u5165\uff08\u5b9e\u9645 ' + sampleRate + 'Hz\uff09');
    var opt = options || {};
    var bpm = opt.bpm || 120;
    var N = samples.length;
    if (N < HOP * 4) fail('EMPTY_SCORE', '\u97f3\u9891\u65f6\u957f\u8fc7\u77ed\uff0c\u65e0\u6cd5\u63d0\u53d6\u65cb\u5f8b');
    var x = highpass150(samples, AUDIO_FS);
    // 音高分析用带限信号（旋律/人声频带），音头分析仍用全频带（鼓点也是音头）
    var xMel = lowpass2(x, AUDIO_FS, MELODY_HIGH_HZ, 0.70710678);
    var buf = new Float32Array(FRAME_LEN);
    var yinBuf = { d: new Float64Array(TAU_MAX + 1), dp: new Float64Array(TAU_MAX + 1) };

    // 频谱通量包络 + 音头 + 自动 BPM
    var flux = onsetEnvelope(x, N);
    var onsets = pickOnsets(flux);
    var bpmUsed = bpm, bpmDetected = null;
    if (opt.bpmAuto) {
      var est = detectTempo(flux);
      if (est && est.bpm >= MIN_BPM && est.bpm <= MAX_BPM) {
        bpmDetected = Math.round(est.bpm);
        bpmUsed = bpmDetected;
      }
    }

    // pass 1: frame-level pitch & rms
    var frames = [];
    var sumRms = 0, voicedCount = 0;
    for (var start = 0; start < N; start += HOP) {
      var count = Math.min(FRAME_LEN, N - start);
      // RMS over the first hop (512 samples) only: a 2048-point RMS looks ahead into the
      // next note and causes false splits inside a sustained note.
      var rmsF = 0, rmsM = 0;
      for (var r = 0; r < HOP; r++) {
        var vf = (r < count) ? x[start + r] : 0;
        var vm = (r < count) ? xMel[start + r] : 0;
        rmsF += vf * vf; rmsM += vm * vm;
      }
      rmsF = Math.sqrt(rmsF / HOP); rmsM = Math.sqrt(rmsM / HOP);
      var midi = null;
      // 只有"全频带够响 + 旋律频带也够响 + 旋律频带占比不过低"才算有声：
      // 这样纯鼓点/纯低音帧不会被 YIN 当成旋律（它们的高次谐波会污染基频估计）。
      if (rmsF >= RMS_FLOOR && rmsM >= RMS_FLOOR * MELODY_RMS_FLOOR && rmsM >= MELODY_ENERGY_RATIO * rmsF) {
        for (var i = 0; i < FRAME_LEN; i++) {
          buf[i] = (i < count) ? xMel[start + i] : 0;
        }
        var res = yinFrame(buf, 0, FRAME_LEN, yinBuf);
        if (res) midi = res.midi;
      }
      if (midi !== null) { sumRms += rmsF; voicedCount++; }
      frames.push({ midi: midi, rms: rmsF, melRms: rmsM, t: start / AUDIO_FS });
    }
    var globalRms = voicedCount > 0 ? sumRms / voicedCount : 0.05;
    if (globalRms < 1e-6) globalRms = 0.05;

    // 5 帧中值滤波：只压掉单帧的八度跳变（偏差 > 7 个半音才改），正常滑音/级进不动
    var mids = frames.map(function (fr) { return fr.midi; });
    for (var mf = 2; mf < mids.length - 2; mf++) {
      if (mids[mf] === null) continue;
      var win = [];
      for (var d = -2; d <= 2; d++) if (mids[mf + d] !== null) win.push(mids[mf + d]);
      if (win.length < 3) continue;
      win.sort(function (a, b) { return a - b; });
      var med = win[win.length >> 1];
      if (Math.abs(med - mids[mf]) > 7) frames[mf].midi = med;
    }

    // 音头索引：帧 -> onset，供同音连击切分与音头时刻吸附使用
    var onsetByFrame = {}, onsetUsed = {};
    onsets.forEach(function (o, idx) {
      if (onsetByFrame[o.frame] === undefined) onsetByFrame[o.frame] = idx;
    });
    // 在给定时刻附近找未使用的音头（优先靠近预测位置者）
    function takeOnsetNear(tPred) {
      var best = -1, bestD = 1e9;
      for (var i = 0; i < onsets.length; i++) {
        if (onsetUsed[i]) continue;
        var dt = onsets[i].t - tPred;
        if (dt < -ONSET_SNAP_BACK || dt > ONSET_SNAP_FWD) continue;
        var ad = Math.abs(dt);
        if (ad < bestD) { bestD = ad; best = i; }
      }
      if (best < 0) return null;
      onsetUsed[best] = true;
      return onsets[best].t;
    }

    // pass 2: 用音头（onset）切分音符；RMS 回升作为兜底（音头漏检时仍能切开同音连击）
    var notes = [];
    var cur = null, prevVoicedRms = 0;
    function finish() {
      if (cur) {
        notes.push({
          note: cur.note, startSec: cur.startSec, endSec: Math.max(cur.endSec, cur.startSec + HOP / AUDIO_FS),
          rmsMax: cur.rmsMax, frames: cur.frames, snapped: cur.snapped
        });
        cur = null;
      }
    }
    function startNote(num, startSec, rms, snapped) {
      cur = { note: num, startSec: startSec, endSec: startSec + HOP / AUDIO_FS, rmsMax: rms, frames: 1, snapped: !!snapped };
    }
    for (var f = 0; f < frames.length; f++) {
      var fr = frames[f];
      if (fr.midi === null) { finish(); prevVoicedRms = 0; continue; }
      var noteNum = Math.round(fr.midi);
      if (cur && noteNum === cur.note) {
        var rise = prevVoicedRms > 1e-9 ? fr.rms / prevVoicedRms : 0;
        var onsetIdx = onsetByFrame[f];
        var hasOnset = onsetIdx !== undefined && !onsetUsed[onsetIdx];
        // 已按音头吸附过的音，前几帧的 RMS 回升就是它自己的起音包络，不能再切一刀
        var needFrames = cur.snapped ? 4 : 2;
        if (cur.frames >= needFrames && (hasOnset || rise >= RMS_RISE_SPLIT)) {
          finish();
          if (hasOnset) {
            onsetUsed[onsetIdx] = true;
            startNote(noteNum, onsets[onsetIdx].t, fr.rms, true);
          } else {
            startNote(noteNum, fr.t, fr.rms, false);
          }
        } else {
          cur.endSec = fr.t + HOP / AUDIO_FS;
          cur.rmsMax = Math.max(cur.rmsMax, fr.rms);
          cur.frames++;
        }
      } else {
        finish();
        // 预测真实音头 ≈ 帧起点 + 半个 YIN 窗；命中音头就直接用音头时刻，省掉固定补偿
        var snappedT = takeOnsetNear(fr.t + ONSET_LEAD_SEC);
        if (snappedT !== null) startNote(noteNum, snappedT, fr.rms, true);
        else startNote(noteNum, fr.t, fr.rms, false);
      }
      prevVoicedRms = fr.rms;
    }
    finish();
    // drop transition fragments shorter than 2 frames (~93 ms); they are pitch glides between notes
    var solid = notes.filter(function (n) { return n.frames >= 2; });
    if (solid.length > 0) notes = solid;
    if (notes.length === 0) fail('EMPTY_SCORE', '\u672a\u80fd\u4ece\u97f3\u9891\u4e2d\u63d0\u53d6\u5230\u65cb\u5f8b\uff08\u53ef\u80fd\u592a\u9759\u6216\u566a\u58f0\u8fc7\u5927\uff09');

    // 短时八度错音修复：前后音同音高、自身只差八度、持续很短 -> 吸附到邻居
    for (var oi = 1; oi < notes.length - 1; oi++) {
      var nn = notes[oi];
      if (nn.frames > 3) continue;
      if (notes[oi - 1].note === notes[oi + 1].note && Math.abs(nn.note - notes[oi - 1].note) === 12) {
        nn.note = notes[oi - 1].note;
      }
    }

    // octave cleansing (works on integer midi)
    var cleansed = cleanseOctaves(notes.map(function (n) {
      return { startSec: n.startSec, endSec: n.endSec, midi: n.note, rmsMax: n.rmsMax, snapped: n.snapped };
    }));
    // shift into 8..20
    var mn = 1e9, mx = -1e9;
    cleansed.forEach(function (n) { if (n.midi < mn) mn = n.midi; if (n.midi > mx) mx = n.midi; });
    var centerShift = Math.round(14 - (mn + mx) / 2);
    var shift = Math.max(8 - mn, Math.min(20 - mx, centerShift));
    var order = 0;
    var raw = [];
    cleansed.forEach(function (n) {
      var pitch = n.midi + shift;
      var inst = instrumentForPitch(pitch);
      var vel = Math.max(1, Math.min(127, Math.round(n.rmsMax / globalRms * 127)));
      var startSec = n.startSec + (n.snapped ? 0 : ONSET_LEAD_SEC);
      raw.push({ grid: secToGrid(startSec, bpmUsed), pitch: pitch, velocity: vel, instrument: inst, order: order++, drum: false });
    });
    // same-pitch gap per (instrument, pitch)
    var groups = {};
    raw.forEach(function (n) { var k = n.instrument + '|' + n.pitch; (groups[k] = groups[k] || []).push(n); });
    Object.keys(groups).forEach(function (k) {
      var arr = groups[k].sort(function (a, b) { return (a.grid - b.grid) || (a.order - b.order); });
      var prev = -1;
      for (var i = 0; i < arr.length; i++) {
        if (i > 0 && arr[i].grid <= prev) arr[i].grid = prev + 1;
        prev = arr[i].grid;
      }
    });
    var score = finalizeScore(raw, bpmUsed);
    score.stats.audioNotes = notes.length;
    score.stats.voicedFrames = voicedCount;
    score.stats.totalFrames = frames.length;
    score.stats.globalRms = globalRms;
    score.stats.onsetCount = onsets.length;
    score.stats.bpmUsed = bpmUsed;
    score.stats.bpmDetected = bpmDetected;
    score.stats.bpmAuto = !!opt.bpmAuto;
    return score;
  }

  // ---------------------------------------------------------------- high-level helpers
  /**
   * Convert a MIDI buffer to SI1 code + info.
   * options: { name, bpm, polyphony, rangeShift, timbre }
   */
  function convertMidi(buffer, options) {
    var opt = options || {};
    var bpm = opt.bpm || 120;
    var parsed = parseMidi(buffer);
    var score = midiToScore(parsed, {
      bpm: bpm, polyphony: opt.polyphony || 'chord', rangeShift: opt.rangeShift || 0, timbre: opt.timbre || 'gm'
    });
    var code = encodeCode({ name: opt.name, bpm: bpm, tracks: score.tracks });
    var dec = decodeCode(code);
    if (dec.tracks.length !== score.tracks.length) fail('SELFTEST', '\u7f16\u7801\u81ea\u68c0\u5931\u8d25');
    return {
      code: code, name: dec.name, bpm: bpm, trackCount: dec.trackCount, noteCount: dec.noteCount,
      durationSec: dec.durationSec, payloadBytes: dec.payloadBytes, textLength: dec.textLength,
      stats: score.stats, tracks: score.tracks, decoded: dec
    };
  }

  function convertAudio(samples, sampleRate, options) {
    var opt = options || {};
    var bpm = opt.bpm || 120;
    var score = audioSignalToScore(samples, sampleRate, { bpm: bpm, bpmAuto: !!opt.bpmAuto });
    if (score.stats.bpmUsed) bpm = score.stats.bpmUsed;
    var code = encodeCode({ name: opt.name, bpm: bpm, tracks: score.tracks });
    var dec = decodeCode(code);
    return {
      code: code, name: dec.name, bpm: bpm, trackCount: dec.trackCount, noteCount: dec.noteCount,
      durationSec: dec.durationSec, payloadBytes: dec.payloadBytes, textLength: dec.textLength,
      stats: score.stats, tracks: score.tracks, decoded: dec
    };
  }

  var API = {
    VERSION: VERSION, MAX_TEXT: MAX_TEXT, MAX_PAYLOAD: MAX_PAYLOAD, MAX_TOTAL_NOTES: MAX_TOTAL_NOTES,
    MAX_NOTES_PER_TRACK: MAX_NOTES_PER_TRACK, MAX_TRACKS: MAX_TRACKS, MIN_BPM: MIN_BPM, MAX_BPM: MAX_BPM,
    NAME_MAX_CHARS: NAME_MAX_CHARS, NAME_MAX_BYTES: NAME_MAX_BYTES, DEFAULT_NAME: DEFAULT_NAME,
    INSTRUMENTS: INSTRUMENTS, GM_TO_INST: GM_TO_INST, AUDIO_FS: AUDIO_FS,
    SI1Error: SI1Error, MidiError: MidiError,
    utf8Encode: utf8Encode, utf8DecodeStrict: utf8DecodeStrict, charCount: charCount,
    crc32: crc32, hex8: hex8, b64urlEncode: b64urlEncode, b64urlDecodeStrict: b64urlDecodeStrict,
    normalizeName: normalizeName, encodeCode: encodeCode, decodeCode: decodeCode, encodePayload: encodePayload,
    secToGrid: secToGrid, drumInstrument: drumInstrument, instrumentForPitch: instrumentForPitch,
    midiToProtoPitch: midiToProtoPitch, finalizeScore: finalizeScore,
    parseMidi: parseMidi, attachSeconds: attachSeconds, midiToScore: midiToScore,
    highpass150: highpass150, lowpass2: lowpass2, cleanseOctaves: cleanseOctaves, audioSignalToScore: audioSignalToScore, yinFrame: yinFrame,
    fftRadix2: fftRadix2, onsetEnvelope: onsetEnvelope, pickOnsets: pickOnsets, detectTempo: detectTempo,
    _audioConst: { FRAME_LEN: FRAME_LEN, HOP: HOP, TAU_MIN: TAU_MIN, TAU_MAX: TAU_MAX, YIN_W: YIN_W, AUDIO_FS: AUDIO_FS },
    convertMidi: convertMidi, convertAudio: convertAudio
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = API;
  global.MusicImCore = API;
})(typeof globalThis !== 'undefined' ? globalThis : this);
