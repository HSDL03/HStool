/* 结构定位工作线程：加载 chunky 引擎，按区块网格扫描并返回结构方块坐标。
   引擎的输入输出都以「区块」为单位（1 区块 = 16 方块），这里统一换算。 */

const WASM_URL = new URL('./chunky.wasm', import.meta.url).href;

const CHUNK = 16;      // 一个区块的边长（方块）
/* 每次调用扫描的区块数：范围越大单块越大，总块数控制在 4~16 个，
   既有进度反馈，又不至于把时间耗在反复初始化上 */
function tileChunks(side) {
  return Math.min(64, Math.max(16, Math.round(side / 4 / CHUNK)));
}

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
    const { getResults } = await import('./locator.js');
    return { getResults };
  })();
  return enginePromise;
}

self.onmessage = async (ev) => {
  const msg = ev.data || {};
  if (msg.cmd !== 'search') return;
  const { seed, edition, dimension, side, pois, cx = 0, cz = 0 } = msg;

  const half = side / 2;                        // 方块半径
  const sx0 = Math.floor((cx - half) / CHUNK);  // 起始区块
  const sz0 = Math.floor((cz - half) / CHUNK);
  const halfC = Math.ceil(half / CHUNK);
  const TILE_C = tileChunks(side);
  const total = Math.ceil((halfC * 2) / TILE_C) ** 2;
  let done = 0;
  const map = new Map();

  try {
    const { getResults } = await boot();
    self.postMessage({ type: 'status', text: '引擎已就绪，开始计算…' });

    const platform = {
      cb3World: {
        edition,
        ...(edition === 'Java' ? { javaVersion: 10210 } : { bedrockVersion: 10210 }),
        config: {},
      },
    };

    for (let z = sz0; z < sz0 + halfC * 2; z += TILE_C) {
      for (let x = sx0; x < sx0 + halfC * 2; x += TILE_C) {
        const res = await getResults({
          params: {
            seed,
            platform,
            tileSize: 16,
            tileScale: 0.25,
            biomeFilter: false,
            dimension,
            pois,
            showBiomes: false,
            biomeHeight: 'worldSurface',
            showHeights: false,
          },
          tile: { x, z, xL: TILE_C, zL: TILE_C, scale: 0.25 },
        });

        const out = res && res.poiResults;
        if (out) {
          for (const type of Object.keys(out)) {
            for (const entry of out[type]) {
              if (!Array.isArray(entry)) continue;
              // entry[0..1] 是区块坐标，换算成该区块中心的方块坐标
              const bx = Math.round(entry[0] * CHUNK + 8);
              const bz = Math.round(entry[1] * CHUNK + 8);
              if (Math.abs(bx - cx) > half || Math.abs(bz - cz) > half) continue;
              const key = type + ':' + bx + ':' + bz;
              if (!map.has(key)) {
                map.set(key, { type, x: bx, z: bz, meta: entry[2] || null });
              }
            }
          }
        }

        done++;
        self.postMessage({ type: 'progress', done, total, found: map.size });
      }
    }

    self.postMessage({ type: 'done', items: Array.from(map.values()), total });
  } catch (err) {
    self.postMessage({ type: 'error', message: (err && err.message) || String(err) });
  }
};
