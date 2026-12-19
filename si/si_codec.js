/*!
 * si_codec.js —— 结构导入器 · 网页端编码器
 *
 * 把 .mcstructure（基岩版结构文件）切成若干「卷」，每卷重新打包成一份
 * 独立、合法的 .mcstructure（只含这一卷的方块子包围盒），再压成 gzip、
 * base64、按 76 字符换行，前面加一行头：
 *
 *     SI1 <卷号>/<总卷> <ox> <oy> <oz> <sx> <sy> <sz>
 *
 * 其中 (ox,oy,oz) 是这一卷在整张结构里的原点，(sx,sy,sz) 是整张结构的尺寸。
 * 游戏里的 mod 端按同样的规则拆包、解压、合并，所以 mod 侧完全复用现有的
 * NBT / mcstructure 解析器，不需要新的格式。
 *
 * UMD：浏览器挂 window.SiCodec，Node 里可以直接 require 做交叉测试。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.SiCodec = factory();
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var TAG_END = 0, TAG_BYTE = 1, TAG_SHORT = 2, TAG_INT = 3, TAG_LONG = 4,
      TAG_FLOAT = 5, TAG_DOUBLE = 6, TAG_BYTE_ARR = 7, TAG_STR = 8,
      TAG_LIST = 9, TAG_COMPOUND = 10, TAG_INT_ARR = 11, TAG_LONG_ARR = 12;

  var HEADER_PREFIX = 'SI1 ';
  var CELLS_PER_VOLUME = 50000;   // 单卷最多多少格（含空气，保证体积可控）
  var B64_LINE = 76;

  // ------------------------------------------------------------ NBT 读
  function Reader(u8) {
    this.u8 = u8;
    this.dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
    this.i = 0;
  }
  Reader.prototype.u1 = function () {
    var v = this.u8[this.i];
    this.i += 1;
    return v;
  };
  Reader.prototype.i1 = function () {
    var v = this.dv.getInt8(this.i);
    this.i += 1;
    return v;
  };
  Reader.prototype.i2 = function () {
    var v = this.dv.getInt16(this.i, true);
    this.i += 2;
    return v;
  };
  Reader.prototype.i4 = function () {
    var v = this.dv.getInt32(this.i, true);
    this.i += 4;
    return v;
  };
  Reader.prototype.i8 = function () {
    var v = this.dv.getBigInt64(this.i, true);
    this.i += 8;
    return v;
  };
  Reader.prototype.f4 = function () {
    var v = this.dv.getFloat32(this.i, true);
    this.i += 4;
    return v;
  };
  Reader.prototype.f8 = function () {
    var v = this.dv.getFloat64(this.i, true);
    this.i += 8;
    return v;
  };
  Reader.prototype.raw = function (n) {
    var v = this.u8.subarray(this.i, this.i + n);
    this.i += n;
    return v;
  };
  Reader.prototype.text = function () {
    var n = this.dv.getUint16(this.i, true);
    this.i += 2;
    var s = this.raw(n);
    return utf8Decode(s);
  };

  var _TD = null, _TE = null;
  function utf8Decode(u8) {
    if (typeof TextDecoder !== 'undefined') {
      if (!_TD) _TD = new TextDecoder('utf-8');
      return _TD.decode(u8);
    }
    var out = '', i = 0;
    while (i < u8.length) {
      var c = u8[i++];
      if (c < 0x80) { out += String.fromCharCode(c); }
      else if (c < 0xE0) { out += String.fromCharCode(((c & 0x1F) << 6) | (u8[i++] & 0x3F)); }
      else if (c < 0xF0) { out += String.fromCharCode(((c & 0x0F) << 12) | ((u8[i++] & 0x3F) << 6) | (u8[i++] & 0x3F)); }
      else {
        var cp = ((c & 0x07) << 18) | ((u8[i++] & 0x3F) << 12) | ((u8[i++] & 0x3F) << 6) | (u8[i++] & 0x3F);
        cp -= 0x10000;
        out += String.fromCharCode(0xD800 + (cp >> 10), 0xDC00 + (cp & 0x3FF));
      }
    }
    return out;
  }
  function utf8Encode(s) {
    if (typeof TextEncoder !== 'undefined') {
      if (!_TE) _TE = new TextEncoder();
      return _TE.encode(s);
    }
    var out = [];
    for (var i = 0; i < s.length; i++) {
      var c = s.charCodeAt(i);
      if (c < 0x80) out.push(c);
      else if (c < 0x800) out.push(0xC0 | (c >> 6), 0x80 | (c & 0x3F));
      else out.push(0xE0 | (c >> 12), 0x80 | ((c >> 6) & 0x3F), 0x80 | (c & 0x3F));
    }
    return new Uint8Array(out);
  }

  var _SCALAR_VIEW = {
    1: 'getInt8', 2: 'getInt16', 3: 'getInt32', 4: 'getBigInt64',
    5: 'getFloat32', 6: 'getFloat64'
  };
  var _SCALAR_SIZE = { 1: 1, 2: 2, 3: 4, 4: 8, 5: 4, 6: 8 };

  function readPayload(r, t) {
    if (t === TAG_BYTE) return { t: t, v: r.i1() };
    if (t === TAG_SHORT) return { t: t, v: r.i2() };
    if (t === TAG_INT) return { t: t, v: r.i4() };
    if (t === TAG_LONG) return { t: t, v: r.i8() };
    if (t === TAG_FLOAT) return { t: t, v: r.f4() };
    if (t === TAG_DOUBLE) return { t: t, v: r.f8() };
    if (t === TAG_BYTE_ARR) return { t: t, v: new Uint8Array(r.raw(r.i4())) };
    if (t === TAG_STR) return { t: t, v: r.text() };
    if (t === TAG_LIST) {
      var et = r.u1();
      var n = r.i4();
      if (et === TAG_END || n <= 0) return { t: t, et: et, v: [] };
      if (_SCALAR_VIEW[et]) {
        // 标量 list 直接落成 typed array：block_indices 动辄百万项，
        // 走对象数组会白白多几百 MB
        var size = _SCALAR_SIZE[et] * n;
        var out;
        if (et === 4) {
          out = new BigInt64Array(n);
          for (var k = 0; k < n; k++) out[k] = r.dv.getBigInt64(r.i + k * 8, true);
        } else {
          out = new (et === 1 ? Int8Array : et === 2 ? Int16Array :
                     et === 3 ? Int32Array : et === 5 ? Float32Array : Float64Array)(n);
          for (var j = 0; j < n; j++) {
            out[j] = r.dv[_SCALAR_VIEW[et]](r.i + j * _SCALAR_SIZE[et], true);
          }
        }
        r.i += size;
        return { t: t, et: et, v: out };
      }
      var arr = [];
      for (var q = 0; q < n; q++) arr.push(readPayload(r, et));
      return { t: t, et: et, v: arr };
    }
    if (t === TAG_COMPOUND) {
      var obj = {};
      for (;;) {
        var ct = r.u1();
        if (ct === TAG_END) return { t: t, v: obj };
        var name = r.text();
        obj[name] = readPayload(r, ct);
      }
    }
    if (t === TAG_INT_ARR) {
      var ni = r.i4();
      var ia = new Int32Array(Math.max(0, ni));
      for (var a = 0; a < ni; a++) ia[a] = r.dv.getInt32(r.i + a * 4, true);
      r.i += 4 * Math.max(0, ni);
      return { t: t, v: ia };
    }
    if (t === TAG_LONG_ARR) {
      var nl = r.i4();
      var la = new BigInt64Array(Math.max(0, nl));
      for (var b = 0; b < nl; b++) la[b] = r.dv.getBigInt64(r.i + b * 8, true);
      r.i += 8 * Math.max(0, nl);
      return { t: t, v: la };
    }
    throw new Error('未知的 NBT 标签类型 ' + t);
  }

  function parseNbt(u8) {
    var r = new Reader(u8);
    var t = r.u1();
    if (t !== TAG_COMPOUND) throw new Error('根标签不是 compound（' + t + '）');
    r.text();
    return readPayload(r, TAG_COMPOUND);
  }

  // ------------------------------------------------------------ NBT 写
  function Writer() {
    this.buf = new Uint8Array(1 << 16);
    this.len = 0;
  }
  Writer.prototype.need = function (n) {
    if (this.len + n <= this.buf.length) return;
    var cap = this.buf.length;
    while (cap < this.len + n) cap *= 2;
    var nb = new Uint8Array(cap);
    nb.set(this.buf.subarray(0, this.len));
    this.buf = nb;
  };
  Writer.prototype.u1 = function (v) {
    this.need(1);
    this.buf[this.len++] = v & 0xFF;
  };
  Writer.prototype.i1 = function (v) { this.need(1); new DataView(this.buf.buffer).setInt8(this.len, v); this.len += 1; };
  Writer.prototype.i2 = function (v) { this.need(2); new DataView(this.buf.buffer).setInt16(this.len, v, true); this.len += 2; };
  Writer.prototype.i4 = function (v) { this.need(4); new DataView(this.buf.buffer).setInt32(this.len, v, true); this.len += 4; };
  Writer.prototype.i8 = function (v) { this.need(8); new DataView(this.buf.buffer).setBigInt64(this.len, BigInt(v), true); this.len += 8; };
  Writer.prototype.f4 = function (v) { this.need(4); new DataView(this.buf.buffer).setFloat32(this.len, v, true); this.len += 4; };
  Writer.prototype.f8 = function (v) { this.need(8); new DataView(this.buf.buffer).setFloat64(this.len, v, true); this.len += 8; };
  Writer.prototype.raw = function (u8) {
    this.need(u8.length);
    this.buf.set(u8, this.len);
    this.len += u8.length;
  };
  Writer.prototype.text = function (s) {
    var bytes = utf8Encode(s);
    this.need(2);
    new DataView(this.buf.buffer).setUint16(this.len, bytes.length, true);
    this.len += 2;
    this.raw(bytes);
  };
  Writer.prototype.toU8 = function () {
    return this.buf.slice(0, this.len);
  };

  function writeScalar(w, t, val) {
    if (t === TAG_BYTE) { w.i1(val); return; }
    if (t === TAG_SHORT) { w.i2(val); return; }
    if (t === TAG_INT) { w.i4(val); return; }
    if (t === TAG_LONG) { w.i8(val); return; }
    if (t === TAG_FLOAT) { w.f4(val); return; }
    if (t === TAG_DOUBLE) { w.f8(val); return; }
    throw new Error('不是标量标签：' + t);
  }

  function writePayload(w, node) {
    var t = node.t, v = node.v, i, n;
    if (t === TAG_BYTE) { w.i1(v); return; }
    if (t === TAG_SHORT) { w.i2(v); return; }
    if (t === TAG_INT) { w.i4(v); return; }
    if (t === TAG_LONG) { w.i8(v); return; }
    if (t === TAG_FLOAT) { w.f4(v); return; }
    if (t === TAG_DOUBLE) { w.f8(v); return; }
    if (t === TAG_BYTE_ARR) { w.i4(v.length); w.raw(v); return; }
    if (t === TAG_STR) { w.text(v); return; }
    if (t === TAG_LIST) {
      w.u1(node.et === undefined ? TAG_END : node.et);
      n = v.length;
      w.i4(n);
      if (node.et === TAG_END || n === 0) return;
      if (v instanceof Int8Array || v instanceof Int16Array || v instanceof Int32Array ||
          v instanceof Float32Array || v instanceof Float64Array || v instanceof BigInt64Array) {
        var size = _SCALAR_SIZE[node.et];
        w.need(size * n);
        var dv = new DataView(w.buf.buffer, w.buf.byteOffset + w.len, size * n);
        if (node.et === 4) {
          for (i = 0; i < n; i++) dv.setBigInt64(i * 8, v[i], true);
        } else {
          var setter = node.et === 1 ? 'setInt8' : node.et === 2 ? 'setInt16' :
                       node.et === 3 ? 'setInt32' : node.et === 5 ? 'setFloat32' : 'setFloat64';
          for (i = 0; i < n; i++) dv[setter](i * size, v[i], true);
        }
        w.len += size * n;
        return;
      }
      // 普通数组：标量数组（例如自己拼的 size = [w,h,d]）按 et 逐个写，
      // 节点数组按子节点递归写
      if (typeof v[0] !== 'object') {
        for (i = 0; i < n; i++) writeScalar(w, node.et, v[i]);
        return;
      }
      for (i = 0; i < n; i++) writePayload(w, v[i]);
      return;
    }
    if (t === TAG_COMPOUND) {
      for (var key in v) {
        if (!Object.prototype.hasOwnProperty.call(v, key)) continue;
        var child = v[key];
        w.u1(child.t);
        w.text(key);
        writePayload(w, child);
      }
      w.u1(TAG_END);
      return;
    }
    if (t === TAG_INT_ARR) {
      w.i4(v.length);
      w.need(4 * v.length);
      var idv = new DataView(w.buf.buffer, w.buf.byteOffset + w.len, 4 * v.length);
      for (i = 0; i < v.length; i++) idv.setInt32(i * 4, v[i], true);
      w.len += 4 * v.length;
      return;
    }
    if (t === TAG_LONG_ARR) {
      w.i4(v.length);
      w.need(8 * v.length);
      var ldv = new DataView(w.buf.buffer, w.buf.byteOffset + w.len, 8 * v.length);
      for (i = 0; i < v.length; i++) ldv.setBigInt64(i * 8, v[i], true);
      w.len += 8 * v.length;
      return;
    }
    throw new Error('无法写出的 NBT 标签类型 ' + t);
  }

  function writeNbt(root) {
    var w = new Writer();
    w.u1(TAG_COMPOUND);
    w.text('');
    writePayload(w, root);
    return w.toU8();
  }

  // ------------------------------------------------------------ 压缩
  function isNode() {
    return typeof process !== 'undefined' && process.versions && process.versions.node;
  }

  function sniff(bytes) {
    if (bytes.length >= 2 && bytes[0] === 0x1F && bytes[1] === 0x8B) return 'gzip';
    if (bytes.length >= 2 && (bytes[0] & 0x0F) === 8 && ((bytes[0] << 8) | bytes[1]) % 31 === 0) return 'deflate';
    return 'raw';
  }

  async function inflateAsync(bytes) {
    var kind = sniff(bytes);
    if (kind === 'raw') return bytes;
    if (isNode()) {
      var zlib = require('zlib');
      return kind === 'gzip' ? zlib.gunzipSync(bytes) : zlib.inflateSync(bytes);
    }
    if (typeof DecompressionStream === 'undefined') {
      throw new Error('这个浏览器不支持解压（缺 DecompressionStream），请用新版 Chrome / Edge');
    }
    var stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream(kind));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  }

  async function deflateAsync(bytes, gzip) {
    if (isNode()) {
      var zlib = require('zlib');
      // level 9：同样的数据能再小 3% 左右，解压端没代价
      var opt = { level: 9 };
      return gzip ? zlib.gzipSync(bytes, opt) : zlib.deflateSync(bytes, opt);
    }
    if (typeof CompressionStream === 'undefined') return null;
    var stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream(gzip ? 'gzip' : 'deflate'));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  }

  // ------------------------------------------------------------ base64
  var B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  function base64(u8) {
    var out = [], chunk = [];
    for (var i = 0; i < u8.length; i += 3) {
      var b0 = u8[i], b1 = i + 1 < u8.length ? u8[i + 1] : 0, b2 = i + 2 < u8.length ? u8[i + 2] : 0;
      chunk.push(B64.charAt(b0 >> 2));
      chunk.push(B64.charAt(((b0 & 3) << 4) | (b1 >> 4)));
      chunk.push(i + 1 < u8.length ? B64.charAt(((b1 & 15) << 2) | (b2 >> 6)) : '=');
      chunk.push(i + 2 < u8.length ? B64.charAt(b2 & 63) : '=');
      if (chunk.length >= 3072) { out.push(chunk.join('')); chunk = []; }
    }
    if (chunk.length) out.push(chunk.join(''));
    return out.join('');
  }

  function wrap76(text) {
    var lines = [];
    for (var i = 0; i < text.length; i += B64_LINE) lines.push(text.slice(i, i + B64_LINE));
    return lines.join('\n');
  }

  // ------------------------------------------------------------ 结构切卷
  function listNumbers(node) {
    if (!node) return null;
    if (node.v instanceof Int32Array || node.v instanceof Int8Array || node.v instanceof Int16Array) return node.v;
    return node.v;
  }

  function readStructure(root) {
    var v = root.v;
    var sizeNode = v.size;
    if (!sizeNode || !sizeNode.v || sizeNode.v.length !== 3) throw new Error('结构缺少 size');
    var sx = sizeNode.v[0] | 0, sy = sizeNode.v[1] | 0, sz = sizeNode.v[2] | 0;
    if (sx <= 0 || sy <= 0 || sz <= 0) throw new Error('结构尺寸非法：' + sx + '×' + sy + '×' + sz);
    var body = v.structure && v.structure.v;
    if (!body) throw new Error('结构缺少 structure 节点');
    var idxNode = body.block_indices;
    if (!idxNode || !idxNode.v || !idxNode.v.length) throw new Error('结构缺少 block_indices');
    var layer0 = listNumbers(idxNode.v[0]);
    var layer1 = idxNode.v.length > 1 ? listNumbers(idxNode.v[1]) : null;
    var palNode = body.palette && body.palette.v && body.palette.v['default'];
    var palList = palNode && palNode.v.block_palette ? palNode.v.block_palette.v : [];
    var bpd = palNode && palNode.v.block_position_data ? palNode.v.block_position_data.v : {};
    var ents = body.entities && body.entities.v ? body.entities.v : [];
    var expect = sx * sy * sz;
    if (layer0.length < expect) throw new Error('block_indices 长度不足：' + layer0.length + ' < ' + expect);
    return {
      sx: sx, sy: sy, sz: sz,
      layer0: layer0, layer1: layer1,
      palette: palList, bpd: bpd, entities: ents,
      format: v.format_version ? v.format_version.v : 1
    };
  }

  /** 把包围盒切成若干「格数 <= CELLS_PER_VOLUME」的盒子 */
  function sliceBox(box, limit) {
    var w = box.x1 - box.x0, h = box.y1 - box.y0, d = box.z1 - box.z0;
    if (w * h * d <= limit) return [box];
    var axis = (w >= h && w >= d) ? 'x' : (h >= d ? 'y' : 'z');
    var size = axis === 'x' ? w : axis === 'y' ? h : d;
    var half = Math.ceil(size / 2);
    var b1 = { x0: box.x0, x1: box.x1, y0: box.y0, y1: box.y1, z0: box.z0, z1: box.z1 };
    var b2 = { x0: box.x0, x1: box.x1, y0: box.y0, y1: box.y1, z0: box.z0, z1: box.z1 };
    if (axis === 'x') { b1.x1 = box.x0 + half; b2.x0 = b1.x1; }
    else if (axis === 'y') { b1.y1 = box.y0 + half; b2.y0 = b1.y1; }
    else { b1.z1 = box.z0 + half; b2.z0 = b1.z1; }
    return sliceBox(b1, limit).concat(sliceBox(b2, limit));
  }

  /** 实体归属哪一卷：先看 XZ 落在谁的范围里，再看 Y；都不中就塞第一卷

  实测（真机样本 si_test）：结构文件里实体的 Pos.y 可能是**世界绝对高度**
  （65），而 X/Z 是结构内相对坐标。按 Y 做严格过滤会把生物整只丢掉，
  所以 Y 只做"优先匹配"，匹配不上就原样保留 Y。
  */
  function pickBox(boxes, px, py, pz) {
    var fallback = null;
    for (var i = 0; i < boxes.length; i++) {
      var b = boxes[i];
      if (px < b.x0 || px >= b.x1 || pz < b.z0 || pz >= b.z1) continue;
      if (py >= b.y0 && py < b.y1) return b;
      if (!fallback) fallback = b;
    }
    return fallback || boxes[0];
  }

  function buildVolumeNbt(info, box, boxes) {
    var sx = info.sx, sy = info.sy, sz = info.sz;
    var w = box.x1 - box.x0, h = box.y1 - box.y0, d = box.z1 - box.z0;
    var cells = w * h * d;
    var plane = sy * sz;
    var localPlane = h * d;

    var out0 = new Int32Array(cells);
    var out1 = info.layer1 ? new Int32Array(cells) : null;
    var remap = new Map();
    var palOut = [];

    function remapIdx(src) {
      if (src < 0) return -1;
      var got = remap.get(src);
      if (got !== undefined) return got;
      var node = info.palette[src];
      if (!node) return -1;
      var at = palOut.length;
      palOut.push(node);
      remap.set(src, at);
      return at;
    }

    var has1 = info.layer1 && info.layer1.length >= sx * plane;
    var i = 0;
    for (var x = box.x0; x < box.x1; x++) {
      for (var y = box.y0; y < box.y1; y++) {
        var row = x * plane + y * sz;
        for (var z = box.z0; z < box.z1; z++) {
          var src = row + z;
          out0[i] = remapIdx(info.layer0[src]);
          if (out1) out1[i] = has1 ? remapIdx(info.layer1[src]) : -1;
          i++;
        }
      }
    }

    // 方块实体：按原始线性下标换算坐标，落在本卷里就搬过来
    var bpdOut = {};
    for (var key in info.bpd) {
      if (!Object.prototype.hasOwnProperty.call(info.bpd, key)) continue;
      var gi = parseInt(key, 10);
      if (!(gi >= 0)) continue;
      var gx = Math.floor(gi / plane);
      var rest = gi - gx * plane;
      var gy = Math.floor(rest / sz);
      var gz = rest - gy * sz;
      if (gx < box.x0 || gx >= box.x1 || gy < box.y0 || gy >= box.y1 || gz < box.z0 || gz >= box.z1) continue;
      var li = (gx - box.x0) * localPlane + (gy - box.y0) * d + (gz - box.z0);
      bpdOut[String(li)] = info.bpd[key];
    }

    // 实体：位置落在本卷里就带上，Pos 换成卷内局部坐标
    var entsOut = [];
    for (var e = 0; e < info.entities.length; e++) {
      var ent = info.entities[e];
      var posNode = ent.v.Pos;
      if (!posNode || !posNode.v || posNode.v.length < 3) posNode = ent.v.pos;
      if (!posNode || !posNode.v || posNode.v.length < 3) continue;
      var px = posNode.v[0], py = posNode.v[1], pz = posNode.v[2];
      if (boxes && pickBox(boxes, px, py, pz) !== box) continue;
      var clone = cloneNode(ent);
      var cp = clone.v.Pos || clone.v.pos;
      cp.v = [px - box.x0,
              (py >= box.y0 && py < box.y1) ? py - box.y0 : py,
              pz - box.z0];
      entsOut.push(clone);
    }

    var paletteDefault = { t: TAG_COMPOUND, v: { block_palette: { t: TAG_LIST, et: TAG_COMPOUND, v: palOut } } };
    if (Object.keys(bpdOut).length) {
      paletteDefault.v.block_position_data = { t: TAG_COMPOUND, v: bpdOut };
    }

    var body = {
      block_indices: { t: TAG_LIST, et: TAG_LIST, v: [
        { t: TAG_LIST, et: TAG_INT, v: out0 }
      ] },
      palette: { t: TAG_COMPOUND, v: { 'default': paletteDefault } }
    };
    if (out1) body.block_indices.v.push({ t: TAG_LIST, et: TAG_INT, v: out1 });
    if (entsOut.length) body.entities = { t: TAG_LIST, et: TAG_COMPOUND, v: entsOut };

    return {
      t: TAG_COMPOUND,
      v: {
        format_version: { t: TAG_INT, v: info.format || 1 },
        size: { t: TAG_LIST, et: TAG_INT, v: [w, h, d] },
        structure: { t: TAG_COMPOUND, v: body }
      }
    };
  }

  function cloneNode(node) {
    if (!node || typeof node !== 'object') return node;
    var t = node.t;
    var v;
    if (t === TAG_COMPOUND) {
      v = {};
      for (var k in node.v) if (Object.prototype.hasOwnProperty.call(node.v, k)) v[k] = cloneNode(node.v[k]);
      return { t: t, v: v };
    }
    if (t === TAG_LIST) {
      if (node.v instanceof Array) {
        v = [];
        for (var i = 0; i < node.v.length; i++) v.push(cloneNode(node.v[i]));
        return { t: t, et: node.et, v: v };
      }
      return { t: t, et: node.et, v: node.v.slice() };
    }
    if (node.v && node.v.slice) return { t: t, v: node.v.slice() };
    return { t: t, v: node.v };
  }

  // ------------------------------------------------------------ SI2 紧凑体
  // 只用于「没有生物 / 没有方块实体」的卷：调色板 + 每格 1 字节下标。
  // 省掉 block_indices 的 4 字节整数和每卷重复的结构字段，实测一卷
  // 4.7 万方块的地图画文本从 33.5KB 降到 23.3KB。字段顺序必须和
  // si_code.py 的 decode_v2 一致（改一边就改另一边）。
  var V2_MAGIC = 'SI2\n';

  function V2Buf() { this.a = []; }
  V2Buf.prototype.u8 = function (v) { this.a.push(v & 255); };
  V2Buf.prototype.uv = function (v) {
    v = v >>> 0;
    while (v >= 128) { this.a.push((v & 127) | 128); v = v >>> 7; }
    this.a.push(v);
  };
  V2Buf.prototype.raw = function (arr) {
    for (var i = 0; i < arr.length; i++) this.a.push(arr[i] & 255);
  };
  V2Buf.prototype.text = function (s) {
    var b = utf8Encode(s);
    this.uv(b.length);
    this.raw(b);
  };
  V2Buf.prototype.bytes = function () { return new Uint8Array(this.a); };

  var _V2VIEW = new DataView(new ArrayBuffer(8));

  function v2Value(b, node) {
    var t = node && node.t;
    var v = node ? node.v : 0;
    if (t === TAG_STR) { b.u8(8); b.text(String(v)); return; }
    if (t === TAG_BYTE) { b.u8(1); b.u8(v); return; }
    if (t === TAG_SHORT) {
      b.u8(2); _V2VIEW.setInt16(0, v, true);
      b.raw(new Uint8Array(_V2VIEW.buffer, 0, 2)); return;
    }
    if (t === TAG_INT) {
      b.u8(3); _V2VIEW.setInt32(0, v, true);
      b.raw(new Uint8Array(_V2VIEW.buffer, 0, 4)); return;
    }
    if (t === TAG_LONG) {
      b.u8(4);
      var hi = Math.floor(v / 4294967296), lo = v >>> 0;
      _V2VIEW.setUint32(0, lo, true);
      _V2VIEW.setUint32(4, hi >>> 0, true);
      b.raw(new Uint8Array(_V2VIEW.buffer, 0, 8)); return;
    }
    if (t === TAG_FLOAT) {
      b.u8(5); _V2VIEW.setFloat32(0, v, true);
      b.raw(new Uint8Array(_V2VIEW.buffer, 0, 4)); return;
    }
    if (t === TAG_DOUBLE) {
      b.u8(6); _V2VIEW.setFloat64(0, v, true);
      b.raw(new Uint8Array(_V2VIEW.buffer, 0, 8)); return;
    }
    b.u8(0);
    b.text(String(v));
  }

  function v2Palette(b, palOut) {
    b.uv(palOut.length);
    for (var i = 0; i < palOut.length; i++) {
      var node = palOut[i] || {};
      var v = node.v || {};
      b.text(String(v.name ? v.name.v : ''));
      var st = (v.states && v.states.v) || {};
      var keys = Object.keys(st);
      b.uv(keys.length);
      for (var j = 0; j < keys.length; j++) {
        b.text(keys[j]);
        v2Value(b, st[keys[j]]);
      }
    }
  }

  function v2Grid(b, arr, cells, narrow) {
    var i, pid;
    if (narrow) {
      for (i = 0; i < cells; i++) {
        pid = arr[i];
        b.u8(pid < 0 ? 0 : pid + 1);
      }
    } else {
      for (i = 0; i < cells; i++) {
        pid = arr[i];
        b.uv(pid < 0 ? 0 : pid + 1);
      }
    }
  }

  /** 紧凑体；这一卷带方块实体/生物就返回 null，交给 NBT 那条路 */
  function buildVolumeV2(info, box, boxes) {
    var sx = info.sx, sy = info.sy, sz = info.sz;
    var w = box.x1 - box.x0, h = box.y1 - box.y0, d = box.z1 - box.z0;
    var cells = w * h * d;
    var plane = sy * sz;
    var out0 = new Int32Array(cells);
    var out1 = info.layer1 ? new Int32Array(cells) : null;
    var remap = new Map();
    var palOut = [];

    function remapIdx(src) {
      if (src < 0) return -1;
      var got = remap.get(src);
      if (got !== undefined) return got;
      var node = info.palette[src];
      if (!node) return -1;
      var at = palOut.length;
      palOut.push(node);
      remap.set(src, at);
      return at;
    }

    var has1 = info.layer1 && info.layer1.length >= sx * plane;
    var i = 0;
    for (var x = box.x0; x < box.x1; x++) {
      for (var y = box.y0; y < box.y1; y++) {
        var row = x * plane + y * sz;
        for (var z = box.z0; z < box.z1; z++) {
          out0[i] = remapIdx(info.layer0[row + z]);
          if (out1) out1[i] = has1 ? remapIdx(info.layer1[row + z]) : -1;
          i++;
        }
      }
    }

    // 液体层整层都是空就不写了（省 cells 个字节，虽然压缩后几乎为 0）
    if (out1) {
      var any = false;
      for (var q = 0; q < cells; q++) {
        if (out1[q] >= 0) { any = true; break; }
      }
      if (!any) out1 = null;
    }

    // 方块实体：落在这一卷里就退回 SI1（NBT 才能表达）
    for (var key in info.bpd) {
      if (!Object.prototype.hasOwnProperty.call(info.bpd, key)) continue;
      var gi = parseInt(key, 10);
      if (!(gi >= 0)) continue;
      var gx = Math.floor(gi / plane);
      var rest = gi - gx * plane;
      var gy = Math.floor(rest / sz);
      var gz = rest - gy * sz;
      if (gx >= box.x0 && gx < box.x1 && gy >= box.y0 && gy < box.y1 &&
          gz >= box.z0 && gz < box.z1) return null;
    }
    // 生物：归属这一卷就退回 SI1
    for (var e = 0; e < info.entities.length; e++) {
      var ent = info.entities[e];
      var posNode = ent.v.Pos;
      if (!posNode || !posNode.v || posNode.v.length < 3) posNode = ent.v.pos;
      if (!posNode || !posNode.v || posNode.v.length < 3) continue;
      if (boxes && pickBox(boxes, posNode.v[0], posNode.v[1], posNode.v[2]) === box) return null;
    }

    var b = new V2Buf();
    b.raw(utf8Encode(V2_MAGIC));
    b.uv(w);
    b.uv(h);
    b.uv(d);
    v2Palette(b, palOut);
    var narrow = palOut.length <= 255;
    b.u8(narrow ? 1 : 0);
    v2Grid(b, out0, cells, narrow);
    if (out1) {
      b.u8(1);
      v2Grid(b, out1, cells, narrow);
    } else {
      b.u8(0);
    }
    return b.bytes();
  }

  /** 一次性编码：返回 { text, volumes:[{index,total,origin,size,chars}], stats } */
  async function encode(buffer, options) {
    options = options || {};
    var limit = options.cellsPerVolume || CELLS_PER_VOLUME;
    var raw = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
    var plainNbt = await inflateAsync(raw);
    var root = parseNbt(plainNbt);
    var info = readStructure(root);
    var boxes = sliceBox({ x0: 0, x1: info.sx, y0: 0, y1: info.sy, z0: 0, z1: info.sz }, limit);
    var total = boxes.length;
    var volumes = [];
    var parts = [];
    for (var i = 0; i < total; i++) {
      var box = boxes[i];
      // 能走紧凑体就走紧凑体：省掉整套 NBT 组装，文本还小 30%
      // options.noV2 只给测试/兜底用（比如某版引擎不认紧凑体）
      var v2 = options.noV2 ? null : buildVolumeV2(info, box, boxes);
      var nbtBytes = v2 || writeNbt(buildVolumeNbt(info, box, boxes));
      var packed = await deflateAsync(nbtBytes, true);
      var payload;
      var kind;
      if (packed && packed.length < nbtBytes.length) { payload = packed; kind = 'gzip'; }
      else { payload = nbtBytes; kind = 'raw'; }
      var b64 = wrap76(base64(payload));
      var header = HEADER_PREFIX + (i + 1) + '/' + total + ' ' +
                   box.x0 + ' ' + box.y0 + ' ' + box.z0 + ' ' + info.sx + ' ' + info.sy + ' ' + info.sz + ' ';
      var text = header + '\n' + b64;
      parts.push(text);
      volumes.push({
        index: i + 1, total: total,
        origin: [box.x0, box.y0, box.z0],
        size: [box.x1 - box.x0, box.y1 - box.y0, box.z1 - box.z0],
        chars: text.length,
        bytes: payload.length,
        kind: kind,
        fmt: v2 ? 'si2' : 'si1'
      });
    }
    return {
      text: parts.join('\n\n'),
      volumes: volumes,
      stats: { size: [info.sx, info.sy, info.sz], cells: info.sx * info.sy * info.sz, total: total }
    };
  }

  return {
    TAG_END: TAG_END, TAG_BYTE: TAG_BYTE, TAG_SHORT: TAG_SHORT, TAG_INT: TAG_INT,
    TAG_LONG: TAG_LONG, TAG_FLOAT: TAG_FLOAT, TAG_DOUBLE: TAG_DOUBLE,
    TAG_BYTE_ARR: TAG_BYTE_ARR, TAG_STR: TAG_STR, TAG_LIST: TAG_LIST,
    TAG_COMPOUND: TAG_COMPOUND, TAG_INT_ARR: TAG_INT_ARR, TAG_LONG_ARR: TAG_LONG_ARR,
    HEADER_PREFIX: HEADER_PREFIX,
    parseNbt: parseNbt,
    writeNbt: writeNbt,
    inflateAsync: inflateAsync,
    deflateAsync: deflateAsync,
    base64: base64,
    sliceBox: sliceBox,
    readStructure: readStructure,
    buildVolumeNbt: buildVolumeNbt,
    encode: encode,
    CELLS_PER_VOLUME: CELLS_PER_VOLUME
  };
});
