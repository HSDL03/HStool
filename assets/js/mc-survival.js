/* 方块纪元：与渲染器解耦的生存规则，以及轻量生物 AI。
   所有规则只接受固定步长 dt；暂停时宿主不会调用 update。 */
(function (global) {
  'use strict';
  var AIR_SECONDS = 15, MAX_DROPS = 96;
  function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }
  function finite(v, fallback) { return typeof v === 'number' && isFinite(v) ? v : fallback; }
  function stack(v, valid) {
    if (!v || !valid(v.id | 0)) return null;
    var result = { id: v.id | 0, count: clamp(v.count | 0, 1, 64) };
    if (typeof v.dur === 'number' && isFinite(v.dur)) result.dur = clamp(v.dur | 0, 0, 100000);
    return result;
  }
  function inventory(data, valid, sizes) {
    var s = sizes || { hotbar: 9, backpack: 27, armor: 4 };
    function list(input, length) {
      var out = [], arr = Array.isArray(input) ? input : [];
      for (var i = 0; i < length; i++) out.push(stack(arr[i], valid));
      return out;
    }
    data = data || {};
    return {
      hotbar: list(data.hotbar, s.hotbar), backpack: list(data.backpack, s.backpack),
      armor: list(data.armor, s.armor), offhand: stack(data.offhand, valid)
    };
  }
  function xpNeeded(level) { return level < 16 ? 2 * level + 7 : level < 31 ? 5 * level - 38 : 9 * level - 158; }
  function addXP(player, amount) {
    var xp = player.xp || (player.xp = { level: 0, progress: 0, total: 0 });
    xp.level = clamp(xp.level | 0, 0, 10000);
    xp.total = Math.max(0, finite(xp.total, 0)) + Math.max(0, amount | 0);
    var points = Math.floor(clamp(finite(xp.progress, 0), 0, .9999) * xpNeeded(xp.level)) + Math.max(0, amount | 0);
    while (points >= xpNeeded(xp.level)) { points -= xpNeeded(xp.level); xp.level++; }
    xp.progress = points / xpNeeded(xp.level);
    return xp;
  }
  function oxygenStep(player, dt, submerged) {
    if (submerged) {
      player.air = Math.max(0, finite(player.air, 300) - dt * 20);
      if (player.air > 0) { player.drownTimer = 0; return 0; }
      player.drownTimer = finite(player.drownTimer, 0) + dt;
      if (player.drownTimer >= 2) { player.drownTimer -= 2; return 2; }
    } else {
      player.air = Math.min(300, finite(player.air, 300) + dt * 80);
      player.drownTimer = 0;
    }
    return 0;
  }
  function rayBox(origin, dir, box, range) {
    var tmin = 0, tmax = range;
    for (var i = 0; i < 3; i++) {
      var axis = i === 0 ? 'x' : i === 1 ? 'y' : 'z';
      var d = dir[axis], o = origin[axis];
      if (Math.abs(d) < 1e-8) { if (o < box[i] || o > box[i + 3]) return null; continue; }
      var a = (box[i] - o) / d, b = (box[i + 3] - o) / d;
      if (a > b) { var tmp = a; a = b; b = tmp; }
      tmin = Math.max(tmin, a); tmax = Math.min(tmax, b);
      if (tmin > tmax) return null;
    }
    return tmin;
  }
  function aim(origin, dir, entities, range, blocked) {
    var best = null, distance = range;
    for (var i = 0; i < entities.length; i++) {
      var e = entities[i], r = e.radius || .55, h = e.height || 1.8;
      var t = rayBox(origin, dir, [e.pos.x - r, e.pos.y, e.pos.z - r, e.pos.x + r, e.pos.y + h, e.pos.z + r], distance);
      if (t == null || (blocked && blocked(origin, dir, t))) continue;
      best = e; distance = t;
    }
    return best;
  }
  function hash(seed, salt) {
    var h = Math.imul(seed | 0, 0x9e3779b1) ^ Math.imul(salt | 0, 0x85ebca6b);
    h = Math.imul(h ^ (h >>> 16), 0x7feb352d);
    return (h ^ (h >>> 16)) >>> 0;
  }
  function createEntities(o) {
    var mobs = [], bolts = [], spawnTimer = 2, boltGeo = null, nextId = 1;
    var T = o.THREE;
    function mat(color) { return new T.MeshLambertMaterial({ color: color }); }
    function box(g, w, h, d, x, y, z, color) {
      var m = new T.Mesh(new T.BoxGeometry(w, h, d), mat(color));
      m.position.set(x, y, z); g.add(m); return m;
    }
    function model(type) {
      var g = new T.Group(), legs = [], color = type === 'skeleton' ? 0xbfc2b7 : type === 'spider' ? 0x302b31 : 0x376f75;
      if (type === 'spider') {
        box(g, 1.15, .45, 1.35, 0, .55, .1, color);
        box(g, .8, .5, .65, 0, .55, -.75, 0x27232a);
        for (var i = 0; i < 4; i++) for (var side = -1; side <= 1; side += 2) {
          var leg = box(g, .85, .12, .13, side * .75, .42, -.5 + i * .35, color);
          leg.rotation.z = side * -.35; legs.push(leg);
        }
        box(g, .12, .1, .06, -.2, .63, -1.09, 0xdd3030);
        box(g, .12, .1, .06, .2, .63, -1.09, 0xdd3030);
      } else {
        box(g, .55, .7, .3, 0, 1.1, 0, color);
        box(g, .5, .5, .5, 0, 1.7, 0, type === 'skeleton' ? 0xd4d7cb : 0x537e48);
        if (type === 'zombie') {
          box(g, .12, .09, .025, -.12, 1.75, -.263, 0x171b15);
          box(g, .12, .09, .025, .12, 1.75, -.263, 0x171b15);
        } else {
          box(g, .13, .12, .025, -.13, 1.75, -.263, 0x252a27);
          box(g, .13, .12, .025, .13, 1.75, -.263, 0x252a27);
        }
        for (var side2 = -1; side2 <= 1; side2 += 2) {
          legs.push(box(g, .2, .72, .22, side2 * .16, .37, 0, type === 'skeleton' ? 0xbfc2b7 : 0x344577));
          box(g, .18, .72, .18, side2 * .39, 1.15, -.18, color).rotation.x = -.6;
        }
        if (type === 'skeleton') {
          box(g, .06, .8, .08, .55, 1.2, -.28, 0x654225);
          box(g, .06, .3, .08, .55, 1.65, -.23, 0x654225).rotation.x = -.55;
          box(g, .06, .3, .08, .55, .75, -.23, 0x654225).rotation.x = .55;
        }
      }
      return { group: g, legs: legs };
    }
    function spawn(type, x, y, z) {
      if (!/^(zombie|skeleton|spider)$/.test(type)) return null;
      var built = model(type), entity = {
        id: nextId++, type: type, mesh: built.group, legs: built.legs,
        pos: { x: x, y: y, z: z }, vel: { x: 0, y: 0, z: 0 }, yaw: 0,
        health: type === 'spider' ? 16 : 20, maxHealth: 20,
        height: type === 'spider' ? .9 : 1.95, radius: type === 'spider' ? .7 : .42,
        attackTimer: 0, think: 0, phase: Math.random() * 6, hurtTimer: 0
      };
      built.group.position.set(x, y, z); o.scene.add(built.group); mobs.push(entity); return entity;
    }
    function remove(entity) {
      var i = mobs.indexOf(entity); if (i < 0) return;
      o.scene.remove(entity.mesh);
      entity.mesh.traverse(function (n) { if (n.geometry) n.geometry.dispose(); if (n.material) n.material.dispose(); });
      mobs.splice(i, 1);
    }
    function hurt(entity, damage, dx, dz) {
      if (!entity || mobs.indexOf(entity) < 0) return false;
      entity.health -= damage; entity.hurtTimer = .25;
      entity.vel.x += dx * 4; entity.vel.z += dz * 4;
      o.sfx('hit', .5);
      if (entity.health <= 0) {
        var drop = entity.type === 'zombie' ? '腐肉' : entity.type === 'skeleton' ? '骨头' : '线';
        if (o.dropItem) o.dropItem(drop, 1 + (Math.random() < .35 ? 1 : 0), entity.pos.x, entity.pos.y + .5, entity.pos.z);
        if (o.gainXP) o.gainXP(entity.type === 'spider' ? 6 : 5);
        remove(entity);
      }
      return true;
    }
    function shoot(e, dx, dy, dz) {
      if (!boltGeo) boltGeo = new T.BoxGeometry(.06, .06, .5);
      var mesh = new T.Mesh(boltGeo, mat(0xd8d2bd));
      mesh.position.set(e.pos.x, e.pos.y + 1.55, e.pos.z); o.scene.add(mesh);
      bolts.push({ mesh: mesh, pos: { x: mesh.position.x, y: mesh.position.y, z: mesh.position.z }, vel: { x: dx * 16, y: dy * 16 + .4, z: dz * 16 }, life: 0 });
    }
    function clear() { while (mobs.length) remove(mobs[0]); for (var i = 0; i < bolts.length; i++) o.scene.remove(bolts[i].mesh); bolts.length = 0; spawnTimer = 2; }
    function spawnNear() {
      for (var i = 0; i < 18; i++) {
        var a = Math.random() * Math.PI * 2, d = 15 + Math.random() * 15;
        var x = Math.floor(o.player.pos.x + Math.cos(a) * d), z = Math.floor(o.player.pos.z + Math.sin(a) * d);
        if (!o.loaded(x, z)) continue;
        var y = o.surface(x, z); if (y == null || y < o.seaLevel) continue;
        if (!o.hasSky || !o.hasSky(x, y + 1, z)) continue;
        var r = Math.random();
        return spawn(r < .42 ? 'zombie' : r < .75 ? 'skeleton' : 'spider', x + .5, y + 1, z + .5);
      }
    }
    function update(dt, env) {
      var survival = env.mode === 'survival' || env.mode === 'hardcore';
      if (!survival || env.difficulty === 'peaceful') { if (mobs.length) clear(); return; }
      spawnTimer -= dt;
      if (spawnTimer <= 0) {
        spawnTimer = 6;
        if (env.night && mobs.length < (env.difficulty === 'hard' ? 14 : 10)) spawnNear();
      }
      for (var i = mobs.length - 1; i >= 0; i--) {
        var e = mobs[i], dx = o.player.pos.x - e.pos.x, dz = o.player.pos.z - e.pos.z;
        var dist = Math.hypot(dx, dz);
        if (dist > 65) { remove(e); continue; }
        e.attackTimer -= dt; e.think -= dt; e.hurtTimer = Math.max(0, e.hurtTimer - dt);
        if (!env.night && e.type !== 'spider' && o.hasSky(Math.floor(e.pos.x), Math.floor(e.pos.y + 1), Math.floor(e.pos.z))) {
          e.health -= dt * 2;
          if (e.health <= 0) { remove(e); continue; }
        }
        var nx = dist > .01 ? dx / dist : 0, nz = dist > .01 ? dz / dist : 0;
        var speed = e.type === 'spider' ? 2.5 : e.type === 'skeleton' && dist < 7 ? -1.5 : dist < 3 && e.type === 'skeleton' ? 0 : e.type === 'skeleton' ? 1.25 : 1.65;
        if (env.difficulty === 'hard') speed *= 1.15;
        e.vel.x += (nx * speed - e.vel.x) * Math.min(1, dt * 5);
        e.vel.z += (nz * speed - e.vel.z) * Math.min(1, dt * 5);
        var oldX = e.pos.x, oldZ = e.pos.z;
        e.pos.x += e.vel.x * dt; e.pos.z += e.vel.z * dt;
        if (o.solid(Math.floor(e.pos.x), Math.floor(e.pos.y + .15), Math.floor(e.pos.z))) { e.pos.x = oldX; e.pos.z = oldZ; e.vel.x *= -.35; e.vel.z *= -.35; }
        e.vel.y -= 25 * dt; e.pos.y += e.vel.y * dt;
        var ground = o.ground(e.pos.x, e.pos.y, e.pos.z, e.height);
        if (ground != null && e.pos.y <= ground) { e.pos.y = ground; e.vel.y = 0; }
        if (e.pos.y < o.minY - 8) { remove(e); continue; }
        if (dist < (e.type === 'spider' ? 1.6 : 1.8) && e.attackTimer <= 0 && o.visible(e.pos, o.player.pos, 1.5)) {
          e.attackTimer = e.type === 'spider' ? 1.05 : 1.35;
          o.damagePlayer(e.type === 'spider' ? 2 : 3, e.type === 'zombie' ? '僵尸' : e.type === 'skeleton' ? '骷髅' : '蜘蛛');
          o.player.vel.x += nx * 3; o.player.vel.z += nz * 3;
        } else if (e.type === 'skeleton' && dist > 5 && dist < 20 && e.attackTimer <= 0 && o.visible({ x: e.pos.x, y: e.pos.y + 1.55, z: e.pos.z }, { x: o.player.pos.x, y: o.player.pos.y + 1.2, z: o.player.pos.z }, 0)) {
          e.attackTimer = env.difficulty === 'hard' ? 1.8 : 2.5;
          var dy = o.player.pos.y + 1.15 - e.pos.y - 1.55;
          shoot(e, nx, dy / Math.max(1, dist), nz);
        }
        e.yaw = Math.atan2(-nx, -nz); e.mesh.position.set(e.pos.x, e.pos.y, e.pos.z); e.mesh.rotation.y = e.yaw;
        e.phase += dt * Math.hypot(e.vel.x, e.vel.z) * 5;
        for (var l = 0; l < e.legs.length; l++) e.legs[l].rotation.x = Math.sin(e.phase + (l % 2) * Math.PI) * .55;
      }
      for (i = bolts.length - 1; i >= 0; i--) {
        var b = bolts[i]; b.life += dt; b.vel.y -= 7 * dt;
        b.pos.x += b.vel.x * dt; b.pos.y += b.vel.y * dt; b.pos.z += b.vel.z * dt;
        b.mesh.position.set(b.pos.x, b.pos.y, b.pos.z); b.mesh.lookAt(b.pos.x + b.vel.x, b.pos.y + b.vel.y, b.pos.z + b.vel.z);
        var dead = b.life > 5 || o.solid(Math.floor(b.pos.x), Math.floor(b.pos.y), Math.floor(b.pos.z));
        var p = o.player.pos;
        if (!dead && Math.abs(b.pos.x - p.x) < .48 && Math.abs(b.pos.z - p.z) < .48 && b.pos.y > p.y && b.pos.y < p.y + 1.85) {
          o.damagePlayer(env.difficulty === 'hard' ? 4 : 3, '骷髅的箭'); dead = true;
        }
        if (dead) { o.scene.remove(b.mesh); bolts.splice(i, 1); }
      }
    }
    return { mobs: mobs, spawn: spawn, hurt: hurt, update: update, clear: clear };
  }
  global.MCSurvival = {
    version: 2, inventory: inventory, xpNeeded: xpNeeded, addXP: addXP,
    oxygenStep: oxygenStep, aim: aim, rayBox: rayBox, createEntities: createEntities,
    seed: hash, clamp: clamp
  };
})(typeof window !== 'undefined' ? window : globalThis);
