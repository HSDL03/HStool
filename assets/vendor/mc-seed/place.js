/* 结构放置算法：按原版 RandomSpreadStructurePlacement 重写。
   engine.js 里的 chunky 引擎只认到 1.21，26.x 新增的结构只能自己算。
   算法来源即 engine.js 内 c()/s()：种子 = seed + salt → nextLong 两次做乘法异或 → 再取区间内偏移。
   已用村庄/海底神殿/林地府邸对拍，结果与引擎完全一致。 */

const MASK48 = (1n << 48n) - 1n;
const MULT = 0x5deece66dn;
const ADD = 0xbn;

class JavaRandom {
  constructor(seed) { this.setSeed(seed); }
  setSeed(s) { this.seed = (BigInt.asIntN(64, BigInt(s)) ^ MULT) & MASK48; }
  next(bits) {
    this.seed = (this.seed * MULT + ADD) & MASK48;
    return Number(BigInt.asIntN(32, this.seed >> BigInt(48 - bits)));
  }
  nextInt(bound) {
    if ((bound & -bound) === bound) return Number((BigInt(bound) * BigInt(this.next(31))) >> 31n);
    let bits, val;
    do { bits = this.next(31); val = bits % bound; } while (bits - val + (bound - 1) < 0);
    return val;
  }
  nextLong() {
    const hi = BigInt.asIntN(64, BigInt(this.next(32)) << 32n);
    return BigInt.asIntN(64, hi + BigInt(this.next(32)));
  }
}

/* 原版 setFeatureSeed：seed + x*341873128712 + z*132897987541 + salt
   （engine.js 里 i() 的做法；上一版误用了 nextLong 异或那套，那是特征生成用的） */
const KX = 341873128712n;
const KZ = 132897987541n;

function regionRandom(seed, regionX, regionZ, salt) {
  const s = BigInt.asIntN(64,
    BigInt.asIntN(64, BigInt(regionX) * KX)
    + BigInt.asIntN(64, BigInt(regionZ) * KZ)
    + BigInt(seed) + BigInt(salt));
  return new JavaRandom(s);
}

/* 一个区域（spacing×spacing 区块）里唯一的候选区块 */
export function potentialChunk(seed, regionX, regionZ, cfg) {
  const range = cfg.spacing - cfg.separation;
  const r = regionRandom(seed, regionX, regionZ, cfg.salt);
  let dx, dz;
  if (cfg.triangular) {
    // 三角分布：两次 nextInt 取平均（原版是整数除法）
    dx = (r.nextInt(range) + r.nextInt(range)) >> 1;
    dz = (r.nextInt(range) + r.nextInt(range)) >> 1;
  } else {
    dx = r.nextInt(range);
    dz = r.nextInt(range);
  }
  return [regionX * cfg.spacing + dx, regionZ * cfg.spacing + dz];
}

/* 枚举区块矩形内的所有候选（含边界多算一圈，调用方自行过滤） */
export function candidatesIn(seed, cfg, chunkX0, chunkZ0, chunkX1, chunkZ1) {
  const out = [];
  const rx0 = Math.floor(chunkX0 / cfg.spacing) - 1, rx1 = Math.floor(chunkX1 / cfg.spacing) + 1;
  const rz0 = Math.floor(chunkZ0 / cfg.spacing) - 1, rz1 = Math.floor(chunkZ1 / cfg.spacing) + 1;
  for (let rz = rz0; rz <= rz1; rz++) {
    for (let rx = rx0; rx <= rx1; rx++) {
      const [cx, cz] = potentialChunk(seed, rx, rz, cfg);
      if (cx < chunkX0 || cx > chunkX1 || cz < chunkZ0 || cz > chunkZ1) continue;
      out.push([cx, cz]);
    }
  }
  return out;
}

/* 26.x 新增结构：废弃营地（spacing 37 / separation 8 / salt 91231127，取自 26.3 jar） */
export const ABANDONED_CAMP = { spacing: 37, separation: 8, salt: 91231127, triangular: false };

/* 废弃营地允许的群系（26.3 jar 的 18 个 has_structure 标签合并后的群系 id）。
   标签里每个只写一个群系名，所以主 id 必须齐全（对照 cubiomes biomes.h）：
   birch_forest=27、cherry_grove=185、meadow=177、pale_garden=186；
   28/156/19/31/133/134/151/166/169 都是同群系的旧版丘陵 id，留下无害。
   1.21 引擎不认识 26.3 新群系 dappled_forest，那片区域引擎报成森林，仍在集合内。 */
export const CAMP_BIOMES = new Set([
  4,                // forest
  27, 155,          // birch_forest / old_growth_birch_forest
  185,              // cherry_grove
  132,              // flower_forest
  177,              // meadow
  32, 33, 160, 161, // old_growth_pine_taiga / old_growth_spruce_taiga
  186,              // pale_garden
  35,               // savanna
  30, 31,           // snowy_taiga
  23, 151,          // sparse_jungle
  6, 134,           // swamp
  5, 19, 133,       // taiga
  34,               // windswept_forest
  38, 166,          // wooded_badlands
  168, 169          // bamboo_jungle
]);
