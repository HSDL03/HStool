/* 结构定位工作线程：加载 chunky 引擎，按区块网格扫描并返回结构方块坐标。
   引擎的输入输出都以「区块」为单位（1 区块 = 16 方块），这里统一换算。
   两种任务：
     scan  —— 给定若干 64×64 区块的格子，返回格子内的结构
     biome —— 给定区块矩形，返回地表群系（含地表高度）栅格，给地图上色用 */

import { candidatesIn, ABANDONED_CAMP, CAMP_BIOMES } from './place.js';

const WASM_URL = new URL('./chunky.wasm', import.meta.url).href;

const CHUNK = 16;        // 一个区块的边长（方块）
const TILE = 64;         // 一格 = 64×64 区块 = 1024 方块

let enginePromise = null;

function boot() {
  if (enginePromise) return enginePromise;
  enginePromise = (async () => {
    const buf = await fetch(WASM_URL).then((r) => {
      if (!r.ok) throw new Error('结构引擎下载失败（' + r.status + '）');
      return r.arrayBuffer();
    });
    globalThis.__CHUNKY_WASM__ = buf;
    globalThis.__CHUNKY_SHIMS__ = {
      EventEmitter: class {
        constructor() { this._m = Object.create(null); }
        addListener(k, f) { (this._m[k] || (this._m[k] = [])).push(f); return this; }
        on(k, f) { return this.addListener(k, f); }
        removeListener(k, f) {
          const a = this._m[k];
          if (a) { const i = a.indexOf(f); if (i >= 0) a.splice(i, 1); }
          return this;
        }
        emit(k, v) { (this._m[k] || []).slice().forEach((f) => f(v)); return true; }
      },
    };
    const { superComplexWasm } = await import('./engine.js');
    globalThis.__CHUNKY_ENGINE__ = superComplexWasm;
    const { getResults, getSupportedPPois } = await import('./locator.js');
    return { getResults, getSupportedPPois };
  })();
  return enginePromise;
}

function platformOf(edition, version = 10210) {
  return {
    cb3World: {
      edition,
      ...(edition === 'Java' ? { javaVersion: version } : { bedrockVersion: version }),
      config: {},
    },
  };
}

/* 废弃营地：26.1 起新增，引擎不认识。
   放置按原版随机散布自行计算（place.js），群系按引擎的区块群系栅格过滤。 */
async function campsInTile(getResults, seed, platform, dimension, tx, tz) {
  const cx = tx * TILE, cz = tz * TILE;
  const cands = candidatesIn(seed, ABANDONED_CAMP, cx, cz, cx + TILE - 1, cz + TILE - 1);
  if (!cands.length) return [];
  const bio = await getResults({
    params: {
      seed, platform, tileSize: 16, tileScale: 1, biomeFilter: false,
      dimension, pois: [], showBiomes: true, biomeHeight: 'worldSurface', showHeights: false,
    },
    tile: { x: cx, z: cz, xL: TILE, zL: TILE, scale: 1 },
  });
  if (!bio.biomes) return [];
  const ids = new Uint8Array(bio.biomes, 0, TILE * TILE);
  const out = [];
  for (const [x, z] of cands) {
    if (!CAMP_BIOMES.has(ids[(z - cz) * TILE + (x - cx)])) continue;
    out.push({ t: 'abandonedCamp', x: x * CHUNK + 8, z: z * CHUNK + 8 });
  }
  return out;
}

async function doScan(msg) {
  const { getResults, getSupportedPPois } = await boot();
  const { seed, edition, dimension, pois, tiles, gen, version, camp } = msg;
  // platform 必须先建好：下面过滤结构类型要用到它
  const platform = platformOf(edition, version);
  const wantCamp = !!camp && dimension === 'overworld';
  let usePois = pois;
  try {
    const supported = new Set(getSupportedPPois(platform).supportedPois);
    usePois = pois.filter((p) => supported.has(p));
  } catch (_) { /* 老版本引擎没有列表时按原样请求 */ }
  if (!usePois.length && !wantCamp) {
    for (const [tx, tz] of tiles) self.postMessage({ type: 'tile', tx, tz, items: [], gen });
    self.postMessage({ type: 'batchdone', gen });
    return;
  }
  let done = 0;
  for (const [tx, tz] of tiles) {
    const cx = tx * TILE, cz = tz * TILE;   // 格子索引 → 起始区块
    const items = [];
    if (usePois.length) {
      const res = await getResults({
        params: {
          seed, platform, tileSize: 16, tileScale: 4, biomeFilter: false,
          dimension, pois: usePois, showBiomes: false, biomeHeight: 'worldSurface', showHeights: false,
        },
        tile: { x: cx, z: cz, xL: TILE, zL: TILE, scale: 4 },
      });
      for (const k in res.poiResults) {
        const arr = res.poiResults[k];
        if (!arr) continue;
        for (const e of arr) {
          // 结果是区块坐标，取区块中心
          items.push({ t: k, x: e[0] * CHUNK + 8, z: e[1] * CHUNK + 8 });
        }
      }
    }
    if (wantCamp) {
      try {
        const c = await campsInTile(getResults, seed, platform, dimension, tx, tz);
        for (const it of c) items.push(it);
      } catch (_) { /* 营地算不出来不影响其它结构 */ }
    }
    done++;
    self.postMessage({ type: 'tile', tx, tz, items, gen });
    self.postMessage({ type: 'progress', done, total: tiles.length, gen });
  }
  self.postMessage({ type: 'batchdone', gen });
}

async function doBiome(msg) {
  const { getResults } = await boot();
  const { seed, edition, dimension, x, z, chunksX, chunksZ, tileScale, gen, version } = msg;
  let res;
  try {
    res = await getResults({
    params: {
      seed, platform: platformOf(edition, version), tileSize: 16, tileScale, biomeFilter: false,
      dimension, pois: [], showBiomes: true, biomeHeight: 'worldSurface', showHeights: true,
    },
      // 群系接口的起点是方块坐标，范围按 4 倍区块数（每个采样点宽 4*tileScale 方块）
      tile: { x: x / CHUNK, z: z / CHUNK, xL: chunksX, zL: chunksZ, scale: tileScale },
    });
  } catch (e) {
    self.postMessage({ type: 'biomedone', empty: true, gen, message: (e && e.message) || String(e) });
    return;
  }
  if (!res.biomes) {
    self.postMessage({ type: 'biomedone', empty: true, gen });
    return;
  }
  const transfer = [res.biomes];
  if (res.heights) transfer.push(res.heights);
  self.postMessage(
    {
      type: 'biomedone', empty: false, gen,
      x, z, chunksX, chunksZ, tileScale,
      biome: res.biomes, heights: res.heights || null,
    },
    transfer
  );
}

self.onmessage = async (ev) => {
  const msg = ev.data || {};
  try {
    if (msg.cmd === 'scan') return await doScan(msg);
    if (msg.cmd === 'biome') return await doBiome(msg);
  } catch (e) {
    self.postMessage({ type: 'error', message: '工作线程(' + msg.cmd + ')：' + ((e && e.message) || e) });
  }
};
