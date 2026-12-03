/* 方块纪元：确定性地形列缓存与独立方块采样。
   种子相同、世界类型相同，任何生成顺序都得到同样的地形。 */
(function (global) {
  'use strict';
  var SIZE = 16;
  function hash(seed, salt) {
    var h = Math.imul(seed | 0, 0x9e3779b1) ^ Math.imul(salt | 0, 0x85ebca6b);
    h = Math.imul(h ^ (h >>> 16), 0x7feb352d);
    h = Math.imul(h ^ (h >>> 15), 0x846ca68b);
    return (h ^ (h >>> 16)) >>> 0;
  }
  function noise(seed, salt, x, z) {
    return hash(seed + Math.imul(x | 0, 0x27d4eb2d) + Math.imul(z | 0, 0x165667b1), salt) / 4294967296;
  }
  function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }
  function make(config) {
    var c = config || {}, seed = c.seed | 0, size = c.size || SIZE;
    var height = c.height || 384, minY = c.minY == null ? -64 : c.minY;
    var sea = c.sea == null ? 63 : c.sea, type = c.worldType || 'default';
    var sample = c.sample, cache = new Map(), calls = 0, misses = 0;
    if (typeof sample !== 'function') throw new Error('mc-world: sample(wx, wz) is required');
    function column(cx, cz) {
      var k = cx + ',' + cz, result = cache.get(k);
      if (result) { cache.delete(k); cache.set(k, result); return result; }
      misses++;
      result = new Array(size * size);
      for (var z = 0; z < size; z++) for (var x = 0; x < size; x++) {
        calls++;
        result[z * size + x] = sample(cx * size + x, cz * size + z);
      }
      cache.set(k, result);
      var limit = Math.max(64, (c.cacheChunks || 128));
      while (cache.size > limit) cache.delete(cache.keys().next().value);
      return result;
    }
    function fill(cx, cz, callbacks) {
      var cb = callbacks || {}, base = c.base || 3, deep = c.deep || 16;
      var sand = c.sand || 6, dirt = c.dirt || 2, grass = c.grass || 1;
      var snow = c.snow || 10, sandstone = c.sandstone || 11, water = c.water || 22;
      var bedrock = c.bedrock || 7, data = new Uint16Array(size * height * size);
      var col = column(cx, cz);
      for (var z = 0; z < size; z++) for (var x = 0; x < size; x++) {
        var p = col[z * size + x], h = clamp(Math.round(p.height), minY + 4, minY + height - 6);
        var top = p.top || (p.biome === 2 ? sand : p.biome === 3 ? snow : grass);
        var under = p.under || (p.biome === 2 ? sandstone : dirt);
        var wx = cx * size + x, wz = cz * size + z;
        var deepLine = 4 + Math.floor(noise(seed, 171, wx, wz) * 5) - 2;
        for (var y = minY; y <= h; y++) {
          var b = y === minY ? bedrock : y < minY + 4 ? (noise(seed, 173 + y, wx, wz) < .5 ? bedrock : base) : y < h - 3 ? base : y < h ? under : top;
          if ((b === base || b === sandstone) && y < deepLine) b = deep;
          if (cb.carve && (b === base || b === deep) && y >= minY + 5 && y <= sea + 8 && cb.carve(wx, y, wz)) b = 0;
          if (b) data[((y - minY) * size + z) * size + x] = b;
        }
        for (y = h + 1; y <= sea; y++) data[((y - minY) * size + z) * size + x] = water;
      }
      return data;
    }
    function surface(x, z) {
      return column(Math.floor(x / size), Math.floor(z / size))[(z - Math.floor(z / size) * size) * size + (x - Math.floor(x / size) * size)];
    }
    return {
      fill: fill, surface: surface,
      stats: function () { return { columns: cache.size, samples: calls, generatedChunks: misses }; },
      clear: function () { cache.clear(); }
    };
  }
  global.MCWorld = { create: make, version: 2 };
})(window);
