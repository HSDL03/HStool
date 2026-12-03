/* 方块纪元：主逻辑（共享闭包，勿拆成独立作用域文件） */
(function () {
  "use strict";

  /* 引擎缺失时给出明确提示，而不是留一块空白画布 + 一串控制台报错 */
  if (typeof THREE === 'undefined') {
    document.addEventListener('DOMContentLoaded', function () {
      var box = document.createElement('div');
      box.style.cssText = 'position:fixed;inset:0;z-index:9999;display:grid;place-items:center;' +
        'background:rgba(20,20,12,.9);color:#e8ffd0;text-align:center;padding:24px;' +
        'font:14px/1.8 "Segoe UI","PingFang SC","Microsoft YaHei",sans-serif';
      box.innerHTML = '<div><div style="font-size:44px;margin-bottom:10px">🧱</div>' +
        '<div style="font-size:16px;font-weight:700;margin-bottom:8px">3D 引擎没能加载</div>' +
        '<div style="opacity:.8;max-width:420px">three.js 加载失败：本地文件缺失或网络被拦截。<br>' +
        '刷新页面试试，或检查 <code>assets/vendor/three.min.js</code> 是否存在。</div>' +
        '<div style="margin-top:16px"><a href="../index.html" style="color:#8ec44a;font-weight:700">← 回工具箱</a></div></div>';
      document.body.appendChild(box);
    });
    return;
  }

  function $(id) { return document.getElementById(id); }
  var storage = {
    get:function(k,d){try{var v=localStorage.getItem(k);return v==null?d:v}catch(e){return d}},
    set:function(k,v){try{localStorage.setItem(k,v);return localStorage.getItem(k)===String(v)}catch(e){return false}},
    getJSON:function(k,d){try{var v=localStorage.getItem(k);return v?JSON.parse(v):d}catch(e){return d}},
    setJSON:function(k,v){try{return this.set(k,JSON.stringify(v))}catch(e){return false}}
  };
  var toastTimer=null;
  function toast(msg){
    var el=$('toast');el.textContent=msg;el.classList.add('show');
    if(toastTimer)clearTimeout(toastTimer);
    toastTimer=setTimeout(function(){el.classList.remove('show')},1600);
  }

  var hasFine=false,hasCoarse=false;
  if(window.matchMedia){try{hasFine=matchMedia('(pointer: fine)').matches;hasCoarse=matchMedia('(pointer: coarse)').matches;}catch(e){}}
  if(!hasFine&&!hasCoarse){hasCoarse=('ontouchstart'in window)||(navigator.maxTouchPoints>0);hasFine=!hasCoarse;}
  var isTouchUI=hasCoarse&&!hasFine;
  var supportsTouch=hasCoarse||('ontouchstart'in window)||(navigator.maxTouchPoints>0);

  var SUPABASE_URL='';   /* 联机后端已下线 */
  var SUPABASE_KEY='';
  var sbClient=null,supabaseReady=false;   /* 联机已下线：不建立任何连接 */

  var appState='mainMenu',prevScreen='mainMenu';
  var gameMode='creative',difficulty='normal',worldType='default';
  var pointerLocked=false,currentWorld=null,currentRoom=null;
  var isMultiplayer=false,flying=false,lastSpaceTap=0;
  var inventoryOpen=false,chatOpen=false;
  var myPlayerName=storage.get('mc3d_player_name','玩家'+Math.floor(Math.random()*1000));

  var DEFAULT_SETTINGS={fov:75,brightness:50,renderDistance:4,viewBobbing:1,sensitivity:2.2,invertMouse:0,autoJump:0,maxFramerate:60,showSun:1,showClouds:1,guiScale:0,volume:55,renderScale:100,touchSneak:0};
  var settings=Object.assign({},DEFAULT_SETTINGS);
  (function(){var s=storage.getJSON('mc3d_settings',null);if(s)Object.assign(settings,s);})();
  function saveSettings(){storage.setJSON('mc3d_settings',settings);}

  var worlds=storage.getJSON('mc3d_worlds',[]);
  if(!Array.isArray(worlds))worlds=[];
  function saveWorlds(){return storage.setJSON('mc3d_worlds',worlds);}

  var WORLD_MIN_Y = -64;
  var WORLD_MAX_Y = 320;
  var WORLD_HEIGHT = WORLD_MAX_Y - WORLD_MIN_Y;
  var SEA_LEVEL = 63;
  var DEEPSLATE_TOP = 4;

  var CHUNK_SIZE = 16;
  var LOAD_RADIUS = Math.max(1, Math.min(16, Math.round(settings.renderDistance / 2)));
  var EYE_HEIGHT = 1.62, PLAYER_HALF = 0.3, PLAYER_HEIGHT = 1.8;
  var GRAVITY = 30, JUMP_VELOCITY = 9.2, WALK_SPEED = 4.5, RUN_SPEED = 7.5, FLY_SPEED = 11;
  var REACH = 6, SWING_DURATION = 0.30;
  var DAY_TICKS=24000;
  var MAX_CHUNK_REBUILDS_PER_FRAME = 3;
  var BREAK_COOLDOWN = 0.40, PLACE_COOLDOWN = 0.45;
  var CULL_DISTANCE_MUL = 1.5, VISIBILITY_UPDATE_INTERVAL = 0.35;

  var BLOCKS={
    1:{name:'草方块',top:0,side:1,bottom:2},2:{name:'泥土',top:2,side:2,bottom:2},
    3:{name:'石头',top:3,side:3,bottom:3},4:{name:'橡木',top:5,side:4,bottom:5},
    5:{name:'橡树叶',top:6,side:6,bottom:6},6:{name:'沙子',top:7,side:7,bottom:7},
    7:{name:'基岩',top:8,side:8,bottom:8},8:{name:'木板',top:9,side:9,bottom:9},
    9:{name:'砖块',top:10,side:10,bottom:10},10:{name:'雪块',top:11,side:12,bottom:2},
    11:{name:'砂岩',top:13,side:14,bottom:13},12:{name:'仙人掌',top:16,side:15,bottom:16},
    13:{name:'云杉木',top:18,side:17,bottom:18},14:{name:'云杉叶',top:19,side:19,bottom:19},
    15:{name:'冰',top:20,side:20,bottom:20},
    16:{name:'深板岩',top:21,side:21,bottom:21},
    17:{name:'煤矿石',top:22,side:22,bottom:22},
    18:{name:'铁矿石',top:23,side:23,bottom:23},
    19:{name:'金矿石',top:24,side:24,bottom:24},
    20:{name:'钻石矿石',top:25,side:25,bottom:25},
    21:{name:'青金石矿石',top:26,side:26,bottom:26},
    22:{name:'水',top:27,side:27,bottom:27},
    23:{name:'水',top:27,side:27,bottom:27},
    24:{name:'水',top:27,side:27,bottom:27},
    25:{name:'水',top:27,side:27,bottom:27},
    26:{name:'水',top:27,side:27,bottom:27},
    27:{name:'水',top:27,side:27,bottom:27},
    28:{name:'水',top:27,side:27,bottom:27},
    29:{name:'水',top:27,side:27,bottom:27}
  };
  /* 22 = 水源；23~29 = 流动水（level 1~7，越远越稀） */
  function isWaterId(b){return b>=22&&b<=29;}
  /* ═══ 红石系统方块 ═══
     30 红石线（信号强度存 wirePower，0~15）
     31 红石火把（常亮，输出 15）
     32 拉杆·关 / 33 拉杆·开
     34 仅作图标占位；红石灯本体是 318，亮灭在渲染时按供电即时判定 */
  function isDecorId(b){return b>=30&&b<=33;}
  function isRsSource(b){return b===33||b===31||b===317||b===186;}
  /* 掉落映射：装饰方块破坏后还原成对应物品；红石矿石掉红石粉 */
  var RS_DROPS={30:1011,31:327,32:326,33:326,34:318,167:1011,178:1011};
  function rsDropCount(b){return (b===167||b===178)?4:1;}
  BLOCKS[30]={name:'红石粉',top:294,side:294,bottom:294,cat:'redstone'};
  BLOCKS[31]={name:'红石火把',top:242,side:242,bottom:242,cat:'redstone'};
  BLOCKS[32]={name:'拉杆',top:241,side:241,bottom:241,cat:'redstone'};
  BLOCKS[33]={name:'拉杆',top:241,side:241,bottom:241,cat:'redstone'};
  BLOCKS[34]={name:'红石灯',top:446,side:446,bottom:446,cat:'redstone'};
  var ITEMS={};
  if(window.MC_ITEMS){
    for(var _ik in MC_ITEMS){
      var _id=MC_ITEMS[_ik];
      ITEMS[_ik]={name:_id.n,tile:_id.t,cat:_id.c,eng:_id.e||''};
    }
  }
  var ALL_BLOCK_IDS=[1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21];
  /* 合并脚本生成的 1.18 前方块（id 100+），并登记进创造物品栏 */
  if(window.MC_BLOCKS){
    for(var _bk in MC_BLOCKS){
      var _bd=MC_BLOCKS[_bk];
      BLOCKS[_bk]={name:_bd.n,top:_bd.t,side:_bd.s,bottom:_bd.b,cat:_bd.c,eng:_bd.e||'',
        front:(_bd.f===undefined?undefined:_bd.f)};
      ALL_BLOCK_IDS.push(Number(_bk));
    }
  }
  /* 取物品名：方块或物品都查 */
  function itemName(id){
    var b=BLOCKS[id]||ITEMS[id];
    return b?b.name:('#'+id);
  }
  function itemEng(id){var b=BLOCKS[id]||ITEMS[id];return b?(b.eng||''):'';}

  /* ═══════════════════════════════════════════════════
     ★ 方块形状（碰撞箱 + 渲染箱体）
     原版每种方块都有自己的 AABB；这里按英文名归类：
       full  整块（默认）
       boxes 局部箱体（台阶/楼梯/栅栏/地毯/雪层…），local 0~1 坐标
       cross 十字面片（花草，无碰撞）
       none  无碰撞、不渲染（空气/光源/屏障）
     物理、射线、渲染共用同一份数据，避免「看着是台阶、踩着是整块」。
     ═══════════════════════════════════════════════════ */
  var SHAPE_FULL={t:'full',b:null},SHAPE_CROSS={t:'cross',b:null},SHAPE_NONE={t:'none',b:null};
  /* b = 渲染箱体；c = 碰撞箱（不给就用 b）。栅栏这类「看着 1 格高、实际 1.5 格挡人」的要分开 */
  function shBoxes(list,collide){return {t:'boxes',b:list,c:collide||list};}
  var SHAPES={};
  var NO_COLLIDE={'air':1,'cave_air':1,'void_air':1,'light':1,'barrier':1,'structure_void':1,
    'moving_piston':1,'fire':1,'soul_fire':1,'water':1,'lava':1,'bubble_column':1,
    'ladder':1,'vine':1,'cobweb':1,'tripwire':1,'tripwire_hook':1,'banner':1};
  var CROSS_EXACT={'grass':1,'fern':1,'short_grass':1,'tall_grass':1,'large_fern':1,
    'dandelion':1,'poppy':1,'blue_orchid':1,'allium':1,'azure_bluet':1,'oxeye_daisy':1,
    'cornflower':1,'lily_of_the_valley':1,'wither_rose':1,'sunflower':1,'lilac':1,
    'rose_bush':1,'peony':1,'brown_mushroom':1,'red_mushroom':1,'dead_bush':1,
    'wheat':1,'carrots':1,'potatoes':1,'beetroots':1,'sweet_berry_bush':1,
    'sugar_cane':1,'kelp':1,'kelp_plant':1,'seagrass':1,'tall_seagrass':1,
    'nether_wart':1,'lily_pad':1,'torchflower':1,'pitcher_plant':1,'pitcher_crop':1};
  var CROSS_SUFFIX=['_sapling','_tulip','_coral','_coral_fan','_roots','_fungus','_sprouts','_shoots'];
  function classifyShape(e){
    if(!e)return SHAPE_FULL;
    /* ★ 不挡人但「看得见」的贴片方块：以前一律 SHAPE_NONE，放下来是隐形的。
       现在给它们薄片模型 + 空碰撞箱（c=[]），看得到、走得过去。 */
    if(e==='ladder'||e==='vine')return shBoxes([[0,0,0,1,1,0.0625]],[]);
    if(/_sign$/.test(e))return shBoxes([[0.06,0,0.4375,0.94,0.875,0.5625]],[]);
    if(/_banner$/.test(e)||e==='banner')return shBoxes([[0.06,0,0.4375,0.94,1,0.5625]],[]);
    if(e==='tripwire')return shBoxes([[0,0.0625,0,1,0.0938,1]],[]);
    if(e==='tripwire_hook')return shBoxes([[0.375,0,0.375,0.625,0.5,0.625]],[]);
    if(e==='cobweb')return SHAPE_CROSS;
    if(NO_COLLIDE[e])return SHAPE_NONE;
    if(CROSS_EXACT[e])return SHAPE_CROSS;
    for(var i=0;i<CROSS_SUFFIX.length;i++){
      var sf=CROSS_SUFFIX[i];
      if(e.length>sf.length&&e.slice(-sf.length)===sf)return SHAPE_CROSS;
    }
    if(e==='bamboo')return SHAPE_CROSS;
    if(/_carpet$/.test(e))return shBoxes([[0,0,0,1,0.0625,1]]);
    if(e==='snow')return shBoxes([[0,0,0,1,0.125,1]]);
    if(/_slab$/.test(e))return shBoxes([[0,0,0,1,0.5,1]]);
    if(/_stairs$/.test(e))return shBoxes([[0,0,0,1,0.5,1],[0,0.5,0,1,1,0.5]]);
    if(/_fence_gate$/.test(e))return shBoxes([[0.375,0,0,0.625,1,1]],[[0.375,0,0,0.625,1.5,1]]);
    if(/_fence$/.test(e))return shBoxes(
      [[0.375,0,0.375,0.625,1,0.625],[0.375,0.75,0,0.625,1,1]],
      [[0.375,0,0.375,0.625,1.5,0.625],[0.375,0.75,0,0.625,1.5,1]]);
    if(/_wall$/.test(e))return shBoxes(
      [[0.25,0,0.25,0.75,1,0.75],[0.25,0.75,0,0.75,1,1]],
      [[0.25,0,0.25,0.75,1.5,0.75],[0.25,0.75,0,0.75,1.5,1]]);
    if(/_door$/.test(e))return shBoxes([[0,0,0,0.1875,1,1]]);
    if(/_trapdoor$/.test(e))return shBoxes([[0,0,0,1,0.1875,1]]);
    if(/_button$/.test(e))return shBoxes([[0.3125,0,0.375,0.6875,0.125,0.625]]);
    if(/_pressure_plate$/.test(e))return shBoxes([[0.0625,0,0.0625,0.9375,0.0625,0.9375]]);
    if(/_pane$/.test(e))return shBoxes([[0.4375,0,0,0.5625,1,1]]);
    if(/_bed$/.test(e))return shBoxes([[0,0,0,1,0.5625,1]]);
    if(/_rail$/.test(e)||e==='rail')return shBoxes([[0,0,0,1,0.0625,1]]);
    if(/_head$/.test(e)||/_skull$/.test(e))return shBoxes([[0.25,0,0.25,0.75,0.5,0.75]]);
    if(/_torch$/.test(e)||e==='torch'||e==='wall_torch')return shBoxes([[0.4375,0,0.4375,0.5625,0.625,0.5625]]);
    if(e==='lantern'||e==='soul_lantern')return shBoxes([[0.3125,0,0.3125,0.6875,0.5625,0.6875]]);
    if(e==='chain')return shBoxes([[0.4375,0,0.4375,0.5625,1,0.5625]]);
    if(e==='end_rod')return shBoxes([[0.375,0,0.375,0.625,1,0.625]]);
    if(e==='cactus')return shBoxes([[0.0625,0,0.0625,0.9375,1,0.9375]]);
    if(e==='chest'||e==='trapped_chest'||e==='ender_chest')return shBoxes([[0.0625,0,0.0625,0.9375,0.875,0.9375]]);
    if(e==='enchanting_table')return shBoxes([[0,0,0,1,0.75,1]]);
    if(e==='end_portal_frame')return shBoxes([[0,0,0,1,0.8125,1]]);
    if(/_anvil$/.test(e))return shBoxes([[0.125,0,0,0.875,1,1]]);
    if(e==='brewing_stand')return shBoxes([[0.4375,0,0.4375,0.5625,0.875,0.5625]]);
    if(e==='hopper')return shBoxes([[0,0,0,1,0.625,1]]);
    if(e==='daylight_detector')return shBoxes([[0,0,0,1,0.375,1]]);
    if(e==='stonecutter')return shBoxes([[0,0,0,1,0.5625,1]]);
    if(e==='grindstone')return shBoxes([[0,0,0.25,1,0.625,0.75]]);
    if(e==='campfire'||e==='soul_campfire')return shBoxes([[0,0,0,1,0.4375,1]]);
    if(e==='farmland'||e==='dirt_path')return shBoxes([[0,0,0,1,0.9375,1]]);
    if(e==='soul_sand')return shBoxes([[0,0,0,1,0.875,1]]);
    if(e==='cake')return shBoxes([[0.0625,0,0.0625,0.9375,0.5,0.9375]]);
    if(e==='flower_pot')return shBoxes([[0.3125,0,0.3125,0.6875,0.375,0.6875]]);
    if(e==='cocoa')return shBoxes([[0.25,0.25,0.4375,0.75,0.75,1]]);
    if(e==='sea_pickle')return shBoxes([[0.25,0,0.25,0.75,0.375,0.75]]);
    if(e==='turtle_egg')return shBoxes([[0.125,0,0.125,0.875,0.4375,0.875]]);
    if(e==='repeater'||e==='comparator')return shBoxes([[0,0,0,1,0.125,1]]);
    if(e==='lever')return shBoxes([[0.3125,0,0.375,0.6875,0.5,0.625]]);
    if(e==='scaffolding')return shBoxes([
      [0,0,0,0.125,1,0.125],[0.875,0,0,1,1,0.125],
      [0,0,0.875,0.125,1,1],[0.875,0,0.875,1,1,1],
      [0,1,0,1,1,1]],[[0,0,0,1,1,1]]);
    if(e==='conduit')return shBoxes([[0.1875,0.1875,0.1875,0.8125,0.8125,0.8125]]);
    return SHAPE_FULL;
  }
  for(var _sb in BLOCKS)SHAPES[_sb]=classifyShape(BLOCKS[_sb].eng||'');
  function shapeOf(b){return SHAPES[b]||SHAPE_FULL;}
  /* ═══════════════════════════════════════════════════
     ★ 门：占上下两格，右键开关。
       下半格渲染整扇门板（1 格高），上半格只为「挡人不穿模」存在但不重复渲染。
       开着的门板绕 Y 转 90°，人能走过去。
     ═══════════════════════════════════════════════════ */
  var openDoors=new Set();
  function isDoorBlock(b){
    var d=BLOCKS[b];
    return !!(d&&/_door$/.test(d.eng||''));
  }
  function doorOpenOrient(d){
    if(d===0)return 4;
    if(d===4)return 1;
    if(d===1)return 5;
    if(d===5)return 0;
    return d;
  }
  /* 门可能是上/下半格，统一找到下半格坐标 */
  function doorBase(x,y,z){
    if(isDoorBlock(getBlock(x,y-1,z)))return y-1;
    return y;
  }
  function doorIsOpen(x,y,z){
    return openDoors.has(oKey(x,doorBase(x,y,z),z));
  }
  function doorToggle(x,y,z){
    if(!isDoorBlock(getBlock(x,y,z)))return false;
    var y0=doorBase(x,y,z);
    var k0=oKey(x,y0,z),k1=oKey(x,y0+1,z);
    if(openDoors.has(k0)){openDoors.delete(k0);openDoors.delete(k1);}
    else{openDoors.add(k0);openDoors.add(k1);}
    markDirty(x,z);
    sfx('click',0.5);swing();
    return true;
  }

  /* ═══════════════════════════════════════════════════
     ★ 方块朝向（所有方块共用一张表）
       键 "wx,wy,wz" → 0..5，编号与 DIRS 一致：+X -X +Y -Y +Z -Z
       4（+Z）= 默认姿态，等于「没旋转」——旧存档里的方块自动落到这一档，
       所以加朝向不会让已有世界里的楼梯/活塞变形。
       模型一律以「正面朝 +Z」为基准，按朝向绕 Y/X 轴旋转。
     ═══════════════════════════════════════════════════ */
  var PISTON_HEAD_ID=40;
  var DIRS=[[1,0,0],[-1,0,0],[0,1,0],[0,-1,0],[0,0,1],[0,0,-1]];
  var ORIENT_DEFAULT=4;
  var bOrient=new Map();
  function oKey(x,y,z){return x+','+y+','+z;}
  function orientAt(wx,wy,wz){
    var d=bOrient.get(oKey(wx,wy,wz));
    return d===undefined?ORIENT_DEFAULT:d;
  }
  function setOrient(wx,wy,wz,d){
    var k=oKey(wx,wy,wz);
    if(d===undefined||d===null||d<0||d===ORIENT_DEFAULT)bOrient.delete(k);
    else bOrient.set(k,d);
  }
  /* 0 = 不定向；1 = 只认水平四向（楼梯/门/箱子…）；2 = 六向（活塞/发射器…） */
  var ORIENT_SIX={'piston':1,'sticky_piston':1,'piston_head':1,'dispenser':1,'dropper':1,
    'observer':1,'end_rod':1,'hopper':1,'command_block':1,
    'chain_command_block':1,'repeating_command_block':1};
  var ORIENT_FOUR={'chest':1,'trapped_chest':1,'ender_chest':1,'furnace':1,
    'blast_furnace':1,'smoker':1,'barrel':1,'carved_pumpkin':1,'jack_o_lantern':1,
    'lectern':1,'stonecutter':1,'grindstone':1,'loom':1,'cartography_table':1,
    'fletching_table':1,'smithing_table':1,'anvil':1,'chipped_anvil':1,'damaged_anvil':1,
    'bee_nest':1,'beehive':1,'campfire':1,'soul_campfire':1};
  function orientKind(eng){
    if(!eng)return 0;
    if(ORIENT_SIX[eng])return 2;
    if(eng==='lever'||/_button$/.test(eng)||/_torch$/.test(eng))return 2;
    if(eng==='ladder'||eng==='vine'||eng==='tripwire_hook')return 1;
    if(ORIENT_FOUR[eng])return 1;
    if(/_stairs$/.test(eng)||/_fence_gate$/.test(eng)||/_door$/.test(eng)||
       /_trapdoor$/.test(eng)||/_sign$/.test(eng)||/_bed$/.test(eng))return 1;
    return 0;
  }
  function orientKindOf(b){var d=BLOCKS[b];return d?orientKind(d.eng):0;}
  /* 点绕方块中心旋转到指定朝向（90° 的整数倍，仍是轴对齐盒） */
  function rotPt(x,y,z,d){
    var u=x-0.5,v=y-0.5,w=z-0.5,a,b,c;
    if(d===0){a=w;b=v;c=-u;}        /* +X */
    else if(d===1){a=-w;b=v;c=u;}   /* -X */
    else if(d===2){a=u;b=w;c=-v;}   /* +Y */
    else if(d===3){a=u;b=-w;c=v;}   /* -Y */
    else if(d===5){a=-u;b=v;c=-w;}  /* -Z（180°） */
    else{a=u;b=v;c=w;}              /* +Z：不动 */
    return [a+0.5,b+0.5,c+0.5];
  }
  function rg(v){return Math.round(v*1e6)/1e6;}   /* 消掉 0.49999999 */
  function rotBox(q,d){
    if(d===ORIENT_DEFAULT)return q;
    var mnx=9,mny=9,mnz=9,mxx=-9,mxy=-9,mxz=-9;
    for(var i=0;i<8;i++){
      var p=rotPt(i&1?q[3]:q[0],i&2?q[4]:q[1],i&4?q[5]:q[2],d);
      if(p[0]<mnx)mnx=p[0]; if(p[0]>mxx)mxx=p[0];
      if(p[1]<mny)mny=p[1]; if(p[1]>mxy)mxy=p[1];
      if(p[2]<mnz)mnz=p[2]; if(p[2]>mxz)mxz=p[2];
    }
    return [rg(mnx),rg(mny),rg(mnz),rg(mxx),rg(mxy),rg(mxz)];
  }
  /* 按坐标查形状：静态形状 × 该格的朝向（渲染箱与碰撞箱一起转） */
  function shapeAt(b,wx,wy,wz){
    var base=shapeOf(b);
    if(base.t!=='boxes')return base;
    var d=orientAt(wx,wy,wz);
    if(isDoorBlock(b)){
      /* 上半格：门板已经由下半格画满，这里不再出几何、也不打碰撞 */
      if(isDoorBlock(getBlock(wx,wy-1,wz)))return SHAPE_NONE;
      if(openDoors.has(oKey(wx,wy,wz)))d=doorOpenOrient(d);
    }
    if(d===ORIENT_DEFAULT)return base;
    var out=new Array(base.b.length);
    for(var i=0;i<base.b.length;i++)out[i]=rotBox(base.b[i],d);
    var col=base.c===base.b?out:null;
    if(!col){
      col=new Array(base.c.length);
      for(var j=0;j<base.c.length;j++)col[j]=rotBox(base.c[j],d);
    }
    return {t:'boxes',b:out,c:col};
  }
  /* 有碰撞：整块或「有实际碰撞箱」的局部箱体（花草/空气/水/贴片件都不挡人） */
  function hasCollision(b){
    if(b===0||isWaterId(b)||isDecorId(b))return false;
    var s=shapeOf(b);
    if(s.t==='full')return true;
    if(s.t!=='boxes')return false;
    var c=s.c||s.b;
    return !!(c&&c.length);
  }

  /* ═══════════════════════════════════════════════════
     ★ 物品元数据：工具种类 / 挖掘等级 / 挖掘速度 / 耐久 / 食物回复
     全部按原版数值整理；工具在物品栏里不可堆叠。
     ═══════════════════════════════════════════════════ */
  var MAT_INFO={
    '木质':{tier:1,dur:59},'石质':{tier:2,dur:131},'铁质':{tier:3,dur:250},
    '金质':{tier:1,dur:32},'钻石':{tier:4,dur:1561},'下界合金':{tier:5,dur:2031}
  };
  var TOOL_SPEED={
    '镐':{'木质':2,'石质':4,'铁质':6,'金质':12,'钻石':8,'下界合金':9},
    '斧':{'木质':2,'石质':4,'铁质':6,'金质':12,'钻石':8,'下界合金':9},
    '锹':{'木质':1.5,'石质':2,'铁质':3,'金质':6,'钻石':4,'下界合金':4.5},
    '锄':{'木质':1,'石质':1,'铁质':1,'金质':1,'钻石':1,'下界合金':1}
  };
  var SWORD_DMG={'木质':4,'石质':5,'铁质':6,'金质':4,'钻石':7,'下界合金':8};
  /* 食物：名称 → [饥饿回复, 饱和度] */
  var FOOD_INFO={
    '面包':[5,6],'熟猪排':[8,12.8],'牛排':[8,12.8],'熟牛肉':[8,12.8],'生牛肉':[3,1.8],
    '熟鸡肉':[6,7.2],'生鸡肉':[2,1.2],'熟羊肉':[6,7.2],'生羊肉':[2,1.2],'熟兔肉':[5,6],'生兔肉':[3,1.8],
    '熟鳕鱼':[5,6],'鳕鱼':[2,1.2],'熟鲑鱼':[6,7.2],'鲑鱼':[2,1.2],
    '苹果':[4,2.4],'金苹果':[4,9.6],'附魔金苹果':[4,9.6],'曲奇':[2,0.4],
    '胡萝卜':[3,3.6],'金胡萝卜':[6,14.4],'马铃薯':[1,0.6],'烤马铃薯':[5,6],
    '甜菜根':[1,0.6],'蘑菇煲':[6,7.2],'南瓜派':[8,4.8],'兔肉煲':[5,6],'甜菜汤':[6,7.2],
    '西瓜片':[2,1.2],'甜浆果':[2,0.4],'发光浆果':[2,0.4],'蛋糕':[14,2.8],'牛奶桶':[0,0],
    '腐肉':[4,0.8],'毒马铃薯':[2,0.4],'蜘蛛眼':[2,1.6],'海带干':[1,0.6]
  };
  var ITEM_META={};
  (function buildItemMeta(){
    for(var k in ITEMS){
      var def=ITEMS[k],id=Number(k),nm=def.name;
      var m=null,mat=null;
      for(var mk in MAT_INFO){if(nm.indexOf(mk)===0){mat=mk;m=MAT_INFO[mk];break;}}
      var kind=null;
      if(mat){
        if(nm.indexOf('镐')>=0)kind='镐';
        else if(nm.indexOf('斧')>=0)kind='斧';
        else if(nm.indexOf('锹')>=0)kind='锹';
        else if(nm.indexOf('锄')>=0)kind='锄';
        else if(nm.indexOf('剑')>=0)kind='剑';
      }
      var meta={name:nm,kind:kind,mat:mat,tier:m?m.tier:0,dur:m?m.dur:0,speed:1,dmg:1,food:null,stack:64,tool:false};
      if(kind&&kind!=='剑'){
        meta.tool=true;meta.stack=1;
        meta.speed=(TOOL_SPEED[kind]&&TOOL_SPEED[kind][mat])||1;
      }else if(kind==='剑'){
        meta.tool=true;meta.stack=1;meta.dmg=SWORD_DMG[mat]||4;
      }
      if(FOOD_INFO[nm]){meta.food=FOOD_INFO[nm][0];meta.sat=FOOD_INFO[nm][1];}
      ITEM_META[id]=meta;
    }
  })();
  function itemMeta(id){return ITEM_META[id]||null;}
  function isToolItem(id){var m=ITEM_META[id];return !!(m&&m.tool);}
  function maxStack(id){var m=ITEM_META[id];return m?m.stack:64;}

  /* ★ 挖掘等级：某些方块必须用对应等级的工具才能掉落 */
  var HARVEST_RULES=[
    {k:'钻石矿石',tool:'镐',lv:3},{k:'金矿石',tool:'镐',lv:3},{k:'红石矿石',tool:'镐',lv:3},
    {k:'青金石矿石',tool:'镐',lv:2},{k:'绿宝石矿石',tool:'镐',lv:3},{k:'铁矿石',tool:'镐',lv:2},
    {k:'煤矿石',tool:'镐',lv:1},{k:'铜矿石',tool:'镐',lv:2},{k:'下界金矿石',tool:'镐',lv:3},
    {k:'下界石英矿石',tool:'镐',lv:2},
    {k:'黑曜石',tool:'镐',lv:4},{k:'哭泣的黑曜石',tool:'镐',lv:4},
    {k:'远古残骸',tool:'镐',lv:4},{k:'下界合金块',tool:'镐',lv:4},{k:'钻石块',tool:'镐',lv:3},
    {k:'金块',tool:'镐',lv:3},{k:'铁块',tool:'镐',lv:2},{k:'铜块',tool:'镐',lv:2},
    {k:'红石块',tool:'镐',lv:2},{k:'青金石块',tool:'镐',lv:2},{k:'绿宝石块',tool:'镐',lv:3},
    {k:'煤炭块',tool:'镐',lv:1},
    {k:'石头',tool:'镐',lv:1},{k:'圆石',tool:'镐',lv:1},{k:'深板岩',tool:'镐',lv:2},
    {k:'平滑石头',tool:'镐',lv:1},
    {k:'石砖',tool:'镐',lv:1},{k:'苔石砖',tool:'镐',lv:1},{k:'裂纹石砖',tool:'镐',lv:1},
    {k:'錾制石砖',tool:'镐',lv:1},{k:'平滑石块',tool:'镐',lv:1},{k:'平滑石砖',tool:'镐',lv:1},
    {k:'花岗岩',tool:'镐',lv:1},{k:'闪长岩',tool:'镐',lv:1},{k:'安山岩',tool:'镐',lv:1},
    {k:'黑石',tool:'镐',lv:1},{k:'玄武岩',tool:'镐',lv:1},{k:'下界岩',tool:'镐',lv:1},
    {k:'末地石',tool:'镐',lv:1},{k:'方解石',tool:'镐',lv:1},{k:'凝灰岩',tool:'镐',lv:1},
    {k:'海晶石',tool:'镐',lv:1},{k:'平滑砂岩',tool:'镐',lv:1},{k:'砂岩',tool:'镐',lv:1},
    {k:'红砂岩',tool:'镐',lv:1},{k:'平滑红砂岩',tool:'镐',lv:1},{k:'石英块',tool:'镐',lv:1},
    {k:'磨制黑石',tool:'镐',lv:1},{k:'磨制玄武岩',tool:'镐',lv:1}
  ];
  var HARVEST_MAP=null;
  function buildHarvestMap(){
    HARVEST_MAP={};
    for(var id in BLOCKS){
      var nm=BLOCKS[id].name,rule=null;
      for(var i=0;i<HARVEST_RULES.length;i++){
        var r=HARVEST_RULES[i];
        if(nm===r.k||nm.indexOf(r.k)===0||nm.indexOf(r.k)>0){rule=r;break;}
      }
      if(rule)HARVEST_MAP[id]={tool:rule.tool,lv:rule.lv};
    }
    HARVEST_MAP[7]={tool:'镐',lv:99};  /* 基岩：永远挖不动 */
  }
  buildHarvestMap();
  function harvestReq(id){return HARVEST_MAP?HARVEST_MAP[id]:null;}

  /* ★ 方块硬度：原版编号 1~21 用手写表，其余按材质推断 */
  var BLOCK_HARDNESS={
    1:0.6,2:0.5,3:1.5,4:2.0,5:0.2,6:0.5,7:-1,8:2.0,
    9:2.0,10:0.5,11:0.8,12:0.4,13:2.0,14:0.2,15:0.5,
    16:3.0,17:3.0,18:3.0,19:3.0,20:3.0,21:3.0,
    30:0.05,31:0.05,32:0.1,33:0.1,34:3.0
  };
  function blockHardness(id){
    if(BLOCK_HARDNESS[id]!==undefined)return BLOCK_HARDNESS[id];
    var nm=(BLOCKS[id]||{}).name||'';
    if(nm.indexOf('基岩')>=0)return -1;
    if(nm.indexOf('黑曜石')>=0)return 50;
    if(nm.indexOf('远古残骸')>=0)return 30;
    if(nm.indexOf('下界合金块')>=0)return 50;
    if(nm.indexOf('玻璃')>=0)return 0.3;
    if(nm.indexOf('地毯')>=0)return 0.1;
    if(nm.indexOf('树叶')>=0)return 0.2;
    if(nm.indexOf('羊毛')>=0)return 0.8;
    if(nm.indexOf('混凝土')>=0)return 1.8;
    if(nm.indexOf('陶瓦')>=0)return 1.5;
    if(nm.indexOf('蓝冰')>=0)return 2.8;
    if(nm.indexOf('浮冰')>=0)return 0.5;
    if(nm.indexOf('冰')>=0)return 0.5;
    if(nm.indexOf('雪')>=0)return 0.5;
    if(nm.indexOf('沙')>=0)return 0.5;
    if(nm.indexOf('砂砾')>=0)return 0.6;
    if(nm.indexOf('黏土')>=0)return 0.6;
    if(nm.indexOf('泥土')>=0||nm.indexOf('砂土')>=0||nm.indexOf('灰化土')>=0||nm.indexOf('菌丝')>=0)return 0.5;
    if(nm.indexOf('草方块')>=0)return 0.6;
    if(nm.indexOf('矿石')>=0)return 3.0;
    if(nm.indexOf('深层')>=0&&nm.indexOf('矿石')>=0)return 4.5;
    if(nm.indexOf('原木')>=0||nm.indexOf('木板')>=0||nm.indexOf('木台阶')>=0||nm.indexOf('楼梯')>=0||nm.indexOf('栅栏')>=0)return 2.0;
    if(nm.indexOf('深板岩')>=0)return 3.0;
    if(nm.indexOf('石')>=0)return 1.5;
    if(nm.indexOf('砖块')>=0)return 2.0;
    if(nm.indexOf('铁块')>=0||nm.indexOf('金块')>=0||nm.indexOf('铜块')>=0||nm.indexOf('钻石块')>=0||
       nm.indexOf('煤炭块')>=0||nm.indexOf('红石块')>=0||nm.indexOf('青金石块')>=0||nm.indexOf('绿宝石块')>=0)return 5.0;
    if(nm.indexOf('岩浆块')>=0)return 0.5;
    if(nm.indexOf('荧石')>=0)return 0.3;
    return 1.0;
  }
  /* ★ 方块对应的工具类别（决定工具加速是否生效） */
  function blockToolClass(id){
    var nm=(BLOCKS[id]||{}).name||'';
    if(nm.indexOf('矿石')>=0)return '镐';
    if(nm.indexOf('石头')>=0||nm.indexOf('石砖')>=0||nm.indexOf('圆石')>=0||nm.indexOf('深板岩')>=0||
       nm.indexOf('黑石')>=0||nm.indexOf('玄武岩')>=0||nm.indexOf('平滑石')>=0||nm.indexOf('石块')>=0||
       nm.indexOf('石')>=0)return '镐';
    if(nm.indexOf('原木')>=0||nm.indexOf('木板')>=0||nm.indexOf('木台阶')>=0||nm.indexOf('栅栏')>=0||nm.indexOf('楼梯')>=0)return '斧';
    if(nm.indexOf('泥土')>=0||nm.indexOf('沙')>=0||nm.indexOf('砂砾')>=0||nm.indexOf('黏土')>=0||nm.indexOf('草方块')>=0)return '锹';
    return null;
  }
  /* ★ 挖掘耗时：原版公式
       base = 硬度 × 1.5（能收获）/ 硬度 × 5（工具等级不够，挖很久且不掉落）
       实际耗时 = base ÷ 工具速度（工具类型对口才生效） */
  function breakTimeFor(id,toolId){
    var h=blockHardness(id);
    if(h<0)return Infinity;
    var req=harvestReq(id);
    var tm=toolId?itemMeta(toolId):null;
    var effective=false;
    if(tm&&tm.tool){
      if(req)effective=(tm.kind===req.tool);
      else{
        var cls=blockToolClass(id);
        effective=(cls?tm.kind===cls:true);
      }
    }
    var harvestOk=canHarvest(id,toolId);
    var base=h*(harvestOk?1.5:5);
    return base/(effective?tm.speed:1);
  }
  /* 当前手持工具能否挖掉这个方块并掉落 */
  function canHarvest(id,toolId){
    var req=harvestReq(id);
    if(!req)return true;
    var tm=toolId?itemMeta(toolId):null;
    if(!tm||!tm.tool)return false;
    return tm.kind===req.tool&&tm.tier>=req.lv;
  }

  /* ═══ 纹理图集 ═══ */
  var ATLAS_COLS=8,ATLAS_ROWS=(window.MC_ATLAS_ROWS&&MC_ATLAS_ROWS>4)?MC_ATLAS_ROWS:4,TILE_PX=16;
  var atlasCanvas=document.createElement('canvas');
  atlasCanvas.width=ATLAS_COLS*TILE_PX;atlasCanvas.height=ATLAS_ROWS*TILE_PX;
  var atlasCtx=atlasCanvas.getContext('2d');
  function c255(v){return v<0?0:(v>255?255:v|0);}
  function nf(g,r,gr,b,v){for(var y=0;y<TILE_PX;y++)for(var x=0;x<TILE_PX;x++){var d=(Math.random()-0.5)*v;g.fillStyle='rgb('+c255(r+d)+','+c255(gr+d)+','+c255(b+d)+')';g.fillRect(x,y,1,1);}}
  function pxf(g,x,y,w,h,c){g.fillStyle=c;g.fillRect(x,y,w,h);}
  function dt(ti,fn){var c=ti%ATLAS_COLS,r=Math.floor(ti/ATLAS_COLS);atlasCtx.save();atlasCtx.translate(c*TILE_PX,r*TILE_PX);atlasCtx.beginPath();atlasCtx.rect(0,0,TILE_PX,TILE_PX);atlasCtx.clip();fn(atlasCtx);atlasCtx.restore();}
  function oreSpots(g,color){
    var spots=[[2,2],[9,3],[4,8],[11,10],[7,5],[12,7],[3,12],[13,13]];
    for(var i=0;i<spots.length;i++){
      pxf(g,spots[i][0],spots[i][1],2,2,color);
      pxf(g,spots[i][0]+1,spots[i][1]-1,1,1,color);
    }
  }
  (function(){
    dt(0,function(g){nf(g,106,170,64,34);for(var i=0;i<14;i++)pxf(g,(Math.random()*15)|0,(Math.random()*15)|0,1,1,'rgba(60,120,35,0.55)');for(var j=0;j<8;j++)pxf(g,(Math.random()*15)|0,(Math.random()*15)|0,1,1,'rgba(170,220,110,0.4)');});
    dt(1,function(g){nf(g,134,96,67,32);for(var x=0;x<TILE_PX;x++){var h=3+((Math.random()*3)|0);for(var y=0;y<h;y++){var d=(Math.random()-0.5)*34;g.fillStyle='rgb('+c255(106+d)+','+c255(170+d)+','+c255(64+d)+')';g.fillRect(x,y,1,1);}}});
    dt(2,function(g){nf(g,134,96,67,34);for(var i=0;i<12;i++)pxf(g,(Math.random()*15)|0,(Math.random()*15)|0,1,1,'rgba(95,66,44,0.5)');});
    dt(3,function(g){nf(g,128,128,128,26);for(var i=0;i<10;i++)pxf(g,(Math.random()*14)|0,(Math.random()*14)|0,2,1,'rgba(90,90,90,0.55)');for(var j=0;j<6;j++)pxf(g,(Math.random()*15)|0,(Math.random()*15)|0,1,1,'rgba(175,175,175,0.5)');});
    dt(4,function(g){nf(g,160,120,75,18);for(var i=0;i<5;i++){var x=1+((Math.random()*14)|0);pxf(g,x,0,1+((Math.random()*2)|0),16,'rgba(112,82,48,0.65)');}pxf(g,0,0,16,1,'rgba(120,88,52,0.5)');pxf(g,0,15,16,1,'rgba(120,88,52,0.5)');});
    dt(5,function(g){nf(g,190,150,100,14);g.strokeStyle='rgba(130,96,56,0.75)';g.lineWidth=1;for(var r=2;r<=7;r+=2){g.beginPath();g.arc(8,8,r,0,Math.PI*2);g.stroke();}pxf(g,7,7,2,2,'rgba(130,96,56,0.85)');});
    dt(6,function(g){nf(g,70,138,55,46);for(var i=0;i<22;i++)pxf(g,(Math.random()*16)|0,(Math.random()*16)|0,1,1,'rgba(30,72,24,0.55)');for(var j=0;j<12;j++)pxf(g,(Math.random()*16)|0,(Math.random()*16)|0,1,1,'rgba(130,200,90,0.45)');});
    dt(7,function(g){nf(g,220,205,140,22);for(var i=0;i<14;i++)pxf(g,(Math.random()*16)|0,(Math.random()*16)|0,1,1,'rgba(190,172,110,0.5)');});
    dt(8,function(g){nf(g,78,78,78,40);for(var i=0;i<14;i++)pxf(g,(Math.random()*13)|0,(Math.random()*13)|0,3,2,'rgba(30,30,30,0.8)');for(var j=0;j<10;j++)pxf(g,(Math.random()*14)|0,(Math.random()*14)|0,2,1,'rgba(140,140,140,0.4)');});
    dt(9,function(g){nf(g,180,140,85,16);pxf(g,0,5,16,1,'rgba(120,88,50,0.85)');pxf(g,0,11,16,1,'rgba(120,88,50,0.85)');pxf(g,0,0,16,1,'rgba(210,175,120,0.5)');pxf(g,4,0,1,5,'rgba(120,88,50,0.6)');pxf(g,11,6,1,5,'rgba(120,88,50,0.6)');pxf(g,7,12,1,4,'rgba(120,88,50,0.6)');});
    dt(10,function(g){nf(g,150,62,46,22);var m='rgba(196,186,176,0.9)';pxf(g,0,0,16,1,m);pxf(g,0,7,16,1,m);pxf(g,0,15,16,1,m);pxf(g,0,1,1,6,m);pxf(g,8,1,1,6,m);pxf(g,4,8,1,7,m);pxf(g,12,8,1,7,m);});
    dt(11,function(g){nf(g,245,248,252,12);for(var i=0;i<10;i++)pxf(g,(Math.random()*16)|0,(Math.random()*16)|0,1,1,'rgba(200,215,235,0.55)');for(var j=0;j<6;j++)pxf(g,(Math.random()*16)|0,(Math.random()*16)|0,1,1,'rgba(255,255,255,0.9)');});
    dt(12,function(g){nf(g,134,96,67,30);for(var x=0;x<TILE_PX;x++){var h=4+((Math.random()*3)|0);for(var y=0;y<h;y++){var d=(Math.random()-0.5)*12;g.fillStyle='rgb('+c255(245+d)+','+c255(248+d)+','+c255(252+d)+')';g.fillRect(x,y,1,1);}}});
    dt(13,function(g){nf(g,220,205,155,16);for(var i=0;i<8;i++)pxf(g,(Math.random()*16)|0,(Math.random()*16)|0,1,1,'rgba(190,175,125,0.55)');});
    dt(14,function(g){nf(g,214,198,148,14);for(var y=2;y<16;y+=4)pxf(g,0,y,16,1,'rgba(178,162,112,0.55)');for(var i=0;i<10;i++)pxf(g,(Math.random()*16)|0,(Math.random()*16)|0,1,1,'rgba(190,175,125,0.4)');});
    dt(15,function(g){nf(g,60,128,55,22);pxf(g,1,0,1,16,'rgba(38,92,36,0.8)');pxf(g,14,0,1,16,'rgba(38,92,36,0.8)');for(var i=0;i<12;i++){var y=(Math.random()*15)|0;var x=3+((Math.random()*10)|0);pxf(g,x,y,1,1,'rgba(230,240,200,0.9)');}});
    dt(16,function(g){nf(g,68,140,60,20);g.strokeStyle='rgba(38,92,36,0.85)';g.lineWidth=1;g.strokeRect(2.5,2.5,11,11);pxf(g,7,7,2,2,'rgba(38,92,36,0.8)');});
    dt(17,function(g){nf(g,96,68,40,18);for(var i=0;i<6;i++){var x=((Math.random()*15)|0);pxf(g,x,0,1+((Math.random()*2)|0),16,'rgba(60,42,24,0.6)');}for(var j=0;j<10;j++)pxf(g,(Math.random()*16)|0,(Math.random()*16)|0,1,1,'rgba(130,95,58,0.45)');});
    dt(18,function(g){nf(g,118,84,50,16);g.strokeStyle='rgba(72,50,28,0.8)';g.lineWidth=1;for(var r=2;r<=7;r+=2){g.beginPath();g.arc(8,8,r,0,Math.PI*2);g.stroke();}pxf(g,7,7,2,2,'rgba(72,50,28,0.9)');});
    dt(19,function(g){nf(g,42,96,52,40);for(var i=0;i<24;i++)pxf(g,(Math.random()*16)|0,(Math.random()*16)|0,1,1,'rgba(22,52,30,0.65)');for(var j=0;j<10;j++)pxf(g,(Math.random()*16)|0,(Math.random()*16)|0,1,1,'rgba(80,150,90,0.5)');});
    dt(20,function(g){nf(g,168,212,240,18);for(var i=0;i<10;i++)pxf(g,(Math.random()*14)|0,(Math.random()*14)|0,1,3,'rgba(220,242,255,0.7)');for(var j=0;j<6;j++)pxf(g,(Math.random()*14)|0,(Math.random()*14)|0,3,1,'rgba(120,175,215,0.6)');});
    dt(21,function(g){nf(g,72,72,78,18);for(var i=0;i<12;i++)pxf(g,(Math.random()*15)|0,(Math.random()*15)|0,2,1,'rgba(48,48,54,0.7)');for(var j=0;j<8;j++)pxf(g,(Math.random()*15)|0,(Math.random()*15)|0,1,1,'rgba(105,105,112,0.5)');});
    dt(22,function(g){nf(g,128,128,128,26);oreSpots(g,'rgba(22,22,22,0.95)');});
    dt(23,function(g){nf(g,128,128,128,26);oreSpots(g,'rgba(206,158,116,0.95)');});
    dt(24,function(g){nf(g,128,128,128,26);oreSpots(g,'rgba(248,220,80,0.95)');});
    dt(25,function(g){nf(g,128,128,128,26);oreSpots(g,'rgba(90,230,230,0.95)');});
    dt(26,function(g){nf(g,128,128,128,26);oreSpots(g,'rgba(45,80,200,0.95)');});
    /* 27：水（半透明材质会再压一层透明，这里只画颜色与波纹） */
    dt(27,function(g){
      nf(g,56,108,196,12);
      for(var i=0;i<20;i++)pxf(g,(Math.random()*15)|0,(Math.random()*16)|0,2,1,'rgba(126,184,242,0.34)');
      for(var j=0;j<12;j++)pxf(g,(Math.random()*16)|0,(Math.random()*15)|0,1,2,'rgba(26,66,146,0.32)');
    });
    /* 红石灯·亮 用原版 redstone_lamp_on 贴图（MC_TEX 里单独占一格），
       以前是在 446 号格上手工叠暖光，但 446 已被 item_name_tag 占用，
       会把命名牌图标画成橙块——已移除。 */
  })();

  /* ═══ 噪声 ═══ */
  var WORLD_SEED=12345678;
  function sh(x,y,s){var h=Math.imul(x|0,0x27d4eb2d);h^=Math.imul(y|0,0x165667b1);h^=Math.imul((WORLD_SEED+(s|0))|0,0x9e3779b9);h=Math.imul(h^(h>>>15),0x85ebca6b);h=Math.imul(h^(h>>>13),0xc2b2ae35);h^=h>>>16;return(h>>>0)/4294967296;}
  function sn(x,y,s){var x0=Math.floor(x),y0=Math.floor(y),fx=x-x0,fy=y-y0;var sx=fx*fx*(3-2*fx),sy=fy*fy*(3-2*fy);var n00=sh(x0,y0,s),n10=sh(x0+1,y0,s),n01=sh(x0,y0+1,s),n11=sh(x0+1,y0+1,s);var a=n00*(1-sx)+n10*sx,b=n01*(1-sx)+n11*sx;return a*(1-sy)+b*sy;}
  function fbm(x,y,s){return sn(x,y,s)*0.5+sn(x*2,y*2,s+1)*0.25+sn(x*4,y*4,s+2)*0.125+sn(x*8,y*8,s+3)*0.0625;}
  /* ★ 3D 哈希 / 噪声（用于大洞穴） */
  function sh3(x,y,z,s){
    var h=Math.imul(x|0,0x27d4eb2d);
    h^=Math.imul(y|0,0x165667b1);
    h^=Math.imul(z|0,0x85ebca6b);
    h^=Math.imul((WORLD_SEED+(s|0))|0,0x9e3779b9);
    h=Math.imul(h^(h>>>15),0x85ebca6b);
    h=Math.imul(h^(h>>>13),0xc2b2ae35);
    h^=h>>>16;
    return (h>>>0)/4294967296;
  }
  function sn3(x,y,z,s){
    var x0=Math.floor(x),y0=Math.floor(y),z0=Math.floor(z);
    var fx=x-x0,fy=y-y0,fz=z-z0;
    var sx=fx*fx*(3-2*fx),sy=fy*fy*(3-2*fy),sz=fz*fz*(3-2*fz);
    function lerp(a,b,t){return a*(1-t)+b*t;}
    var v000=sh3(x0,y0,z0,s),v100=sh3(x0+1,y0,z0,s);
    var v010=sh3(x0,y0+1,z0,s),v110=sh3(x0+1,y0+1,z0,s);
    var v001=sh3(x0,y0,z0+1,s),v101=sh3(x0+1,y0,z0+1,s);
    var v011=sh3(x0,y0+1,z0+1,s),v111=sh3(x0+1,y0+1,z0+1,s);
    var x00=lerp(v000,v100,sx),x10=lerp(v010,v110,sx);
    var x01=lerp(v001,v101,sx),x11=lerp(v011,v111,sx);
    var y0i=lerp(x00,x10,sy),y1i=lerp(x01,x11,sy);
    return lerp(y0i,y1i,sz);
  }

  var BP=0,BF=1,BD=2,BS=3,BM=4,BO=5,BC=6;
  var BI=[
    {name:'平原',color:'#8fd94f'},{name:'森林',color:'#3f9e3a'},{name:'沙漠',color:'#e8d47a'},
    {name:'雪原',color:'#bfe6ff'},{name:'山地',color:'#b8b8b8'},
    {name:'海洋',color:'#3a6fc4'},{name:'沙滩',color:'#e8dba8'}
  ];
  function smooth01(t){t=t<0?0:(t>1?1:t);return t*t*(3-2*t);}

  /* 地形高度 —— 三层噪声分工，替代原来"海平面起步 + 突变山峰"的算法：
       continentalness 决定海陆，erosion 决定平坦/破碎，ridged 噪声决定山脊。
     海平面以下真正存在海底，因此会灌水，出现海、湖岸和沙滩。 */
  var terrainCache=null;
  function tp(wx,wz){return terrainCache?terrainCache.surface(wx,wz):tpRaw(wx,wz);}
  function tpRaw(wx,wz){
    var bs=(worldType==='largeBiomes')?0.45:1, hm=(worldType==='amplified')?1.9:1.0;
    var cont=fbm(wx*0.0042*bs,wz*0.0042*bs,10);
    var ero =fbm(wx*0.013*bs+500,wz*0.013*bs+500,20);
    var rid =fbm(wx*0.021*bs+900,wz*0.021*bs+900,30);
    var temp=fbm(wx*0.0055*bs+1700,wz*0.0055*bs+1700,40);
    var hum =fbm(wx*0.0068*bs+2100,wz*0.0068*bs+2100,50);
    var det =fbm(wx*0.045*bs+2500,wz*0.045*bs+2500,60);

    var land=smooth01((cont-0.40)/0.16);     /* 0=纯海洋 1=纯陆地 */
    var inland=smooth01((cont-0.46)/0.42);
    var deep=1-smooth01((cont-0.20)/0.20);   /* 离岸越远越深 */
    var seaFloor=SEA_LEVEL-3-deep*34;

    var ridge=1-Math.abs(rid*2-1);
    ridge=ridge*ridge*ridge;                 /* 只有脊线附近才凸起 */
    var rough=smooth01(Math.abs(ero-0.5)*2.2);
    var base=SEA_LEVEL+3+inland*14;
    var hills=(0.25+rough*0.8)*9*(1-Math.max(0,ridge-0.5)*1.4)*inland;
    var mount=Math.max(0,ridge-0.52)/0.48;
    mount=Math.pow(mount,1.7)*58*inland*hm;
    var landH=base+hills+mount+det*0.9;

    var h=Math.round(seaFloor*(1-land)+landH*land);
    if(h<WORLD_MIN_Y+4)h=WORLD_MIN_Y+4;
    if(h>WORLD_MAX_Y-6)h=WORLD_MAX_Y-6;

    var biome;
    if(h<SEA_LEVEL-1)biome=(h<SEA_LEVEL-16)?BO:BC;
    else if(h<=SEA_LEVEL+2&&cont<0.52)biome=BC;   /* 只有近海低地才算沙滩 */
    else if(h>SEA_LEVEL+58)biome=BM;
    else if(temp>0.62&&hum<0.42)biome=BD;
    else if(temp<0.36)biome=BS;
    else if(hum>0.56)biome=BF;
    else biome=BP;
    return {height:h,biome:biome,coast:(h>=SEA_LEVEL-1&&h<=SEA_LEVEL+3&&cont<0.54)};
  }

  /* ★ 洞穴系统：隧道 + 大洞穴 + 峡谷 */
  function isCave(wx,wy,wz){
    if(wy<WORLD_MIN_Y+5) return false;
    if(wy>SEA_LEVEL+6) return false;
    /* ① 细隧道（保留原有的连贯隧道） */
    var yOff=wy*0.10;
    var n1=sn(wx*0.065+yOff*0.55,wz*0.065+yOff*0.85,700);
    var n2=sn(wx*0.065-yOff*0.75,wz*0.065+yOff*0.35,701);
    var t=n1-0.5,u=n2-0.5;
    if((t*t+u*u)<0.0042) return true;
    /* ② 大洞穴（大型空腔 / 空洞） */
    var big=sn3(wx*0.016,wy*0.032,wz*0.016,750);
    if(big>0.815 && wy>-52 && wy<SEA_LEVEL+2) return true;
    /* ③ 峡谷（沿一个方向延伸的细长深谷） */
    if(wy>-32 && wy<62){
      var c1=sn(wx*0.0065,wz*0.055,770);
      var c2=sn(wx*0.0065+120,wz*0.055+60,771);
      var cd=Math.abs(c1-0.5)+Math.abs(c2-0.5);
      if(cd<0.026) return true;
    }
    return false;
  }

  var chunkData=new Map(),chunkMeshes=new Map(),waterMeshes=new Map(),decorMeshes=new Map(),dirtyChunks=new Set(),loadingIndicators=new Map();
  var chunkGenTimer=0;
  var worldMods=new Map();
  function ck(cx,cz){return cx+','+cz;}
  function yIdx(wy){return wy-WORLD_MIN_Y;}

  function getBlock(wx,wy,wz){
    if(wy<WORLD_MIN_Y||wy>=WORLD_MAX_Y)return 0;
    var cx=Math.floor(wx/CHUNK_SIZE),cz=Math.floor(wz/CHUNK_SIZE);
    var d=chunkData.get(ck(cx,cz));if(!d)return 0;
    var lx=wx-cx*CHUNK_SIZE,lz=wz-cz*CHUNK_SIZE;
    return d[(yIdx(wy)*CHUNK_SIZE+lz)*CHUNK_SIZE+lx];
  }
  function setBlock(wx,wy,wz,v,record){
    if(wy<WORLD_MIN_Y||wy>=WORLD_MAX_Y)return;
    var cx=Math.floor(wx/CHUNK_SIZE),cz=Math.floor(wz/CHUNK_SIZE);
    var d=chunkData.get(ck(cx,cz));if(!d)return;
    var lx=wx-cx*CHUNK_SIZE,lz=wz-cz*CHUNK_SIZE;
    d[(yIdx(wy)*CHUNK_SIZE+lz)*CHUNK_SIZE+lx]=v;
    /* 朝向跟着方块走：挖掉或换成不定向方块时，丢掉该格残留的朝向 */
    if(v===0||orientKindOf(v)===0)setOrient(wx,wy,wz,undefined);
    /* 红石：任何方块变化都可能影响附近信号 */
    rsTouch(wx,wy,wz);
    if(record!==false){
      var key=ck(cx,cz);
      if(!worldMods.has(key)) worldMods.set(key,{});
      worldMods.get(key)[lx+','+wy+','+lz]=v;
    }
  }
  function isSolid(wx,wy,wz){
    if(wy<WORLD_MIN_Y)return true;
    if(wy>=WORLD_MAX_Y)return false;
    /* 水不实心、装饰件不实心、花草（cross）也不挡人 —— 统一走形状表 */
    return hasCollision(getBlock(wx,wy,wz));
  }
  function isOcc(wx,wy,wz){
    if(wy<WORLD_MIN_Y||wy>=WORLD_MAX_Y)return false;
    var b=getBlock(wx,wy,wz);
    /* 红石装饰件不产生遮挡与环境光遮蔽 */
    if(isDecorId(b))return false;
    return b!==0;
  }

  function growVein(d,cx,cz,x,y,z,oreId,size,seed){
    var placed=0,tries=0;
    while(placed<size&&tries<size*4){
      tries++;
      var lx=x-cx*CHUNK_SIZE,lz=z-cz*CHUNK_SIZE;
      if(lx>=0&&lx<CHUNK_SIZE&&lz>=0&&lz<CHUNK_SIZE&&y>=WORLD_MIN_Y&&y<WORLD_MAX_Y){
        var idx=(yIdx(y)*CHUNK_SIZE+lz)*CHUNK_SIZE+lx;
        if(d[idx]===3||d[idx]===16){d[idx]=oreId;placed++;}
      }
      var dir=Math.floor(sh(x*7+y,z*13,seed+tries)*6);
      if(dir===0)x++;else if(dir===1)x--;
      else if(dir===2)y++;else if(dir===3)y--;
      else if(dir===4)z++;else z--;
    }
  }
  function spawnVein(d,cx,cz,oreId,count,sMin,sMax,yMin,yMax,seedBase){
    for(var i=0;i<count;i++){
      var seed=seedBase+i*137;
      var x=cx*CHUNK_SIZE+Math.floor(sh(cx*31+i,cz*17,seed)*CHUNK_SIZE);
      var z=cz*CHUNK_SIZE+Math.floor(sh(cz*23+i,cx*19,seed+1)*CHUNK_SIZE);
      var y=yMin+Math.floor(sh(i*7,cx+cz*11,seed+2)*(yMax-yMin));
      var size=sMin+Math.floor(sh(i*13,i*29,seed+3)*(sMax-sMin+1));
      growVein(d,cx,cz,x,y,z,oreId,size,seed+10);
    }
  }
  function genOres(d,cx,cz){
    spawnVein(d,cx,cz,17,18, 6,14, 20,130, 1000);
    spawnVein(d,cx,cz,18,14, 5,9, -58,72, 2000);
    spawnVein(d,cx,cz,19,4, 4,7, -60,32, 3000);
    spawnVein(d,cx,cz,20,2, 3,6, -62,16, 4000);
    spawnVein(d,cx,cz,21,3, 4,8, -60,32, 5000);
  }

  /* 调试世界：把全部方块按 8×8 排进 4×4 个区块，左上角第一个区块留给出生点 */
  var DEBUG_CX0=1,DEBUG_CZ0=1,DEBUG_SIDE=4;
  /* ═══════════════════════════════════════════════════
     ★ 调试世界的「非完整方块走廊」
       出生点 (8,8) 正南 z=4 起步，每行 16 个、x 间距 2 格、行距 4 格向北排，
       专门用来逐个看半砖/楼梯/栅栏/火把/锁链/告示牌这些局部箱体与花草。
     ═══════════════════════════════════════════════════ */
  var DEBUG_SPOTS=null,DEBUG_BOX=null,DEBUG_LIST=null;
  function debugSpots(){
    if(DEBUG_SPOTS)return DEBUG_SPOTS;
    var list=[],m=new Map();
    for(var i=0;i<ALL_BLOCK_IDS.length;i++){
      var id=ALL_BLOCK_IDS[i],sh=shapeOf(id);
      if(!sh||(sh.t!=='boxes'&&sh.t!=='cross'))continue;
      var d=BLOCKS[id];
      if(!d||!d.eng)continue;
      list.push(id);
    }
    list.sort(function(a,b){
      var ea=BLOCKS[a].eng,eb=BLOCKS[b].eng;
      if(ea.length!==eb.length)return ea.length-eb.length;   /* 先短名，基础的先出现 */
      return ea<eb?-1:1;
    });
    var PER=16,STEPX=2,GAPZ=4,X0=8,Z0=4;
    list.forEach(function(id,i){
      var gx=i%PER,gz=Math.floor(i/PER);
      m.set((X0+gx*STEPX)+',1,'+(Z0-gz*GAPZ),id);
    });
    var rows=Math.ceil(list.length/PER);
    DEBUG_BOX={x0:X0-2,x1:X0+PER*STEPX+2,z0:Z0-rows*GAPZ-2,z1:Z0+2};
    DEBUG_LIST=list;DEBUG_SPOTS=m;
    return m;
  }
  function debugBlockAt(cx,cz,lx,lz){
    var gx=cx-DEBUG_CX0,gz=cz-DEBUG_CZ0;
    if(gx<0||gz<0||gx>=DEBUG_SIDE||gz>=DEBUG_SIDE)return 0;
    var cell=(gz*DEBUG_SIDE+gx)*64+Math.floor(lz/2)*8+Math.floor(lx/2);
    return ALL_BLOCK_IDS[cell]||0;
  }

  function genChunk(cx,cz){    /* Uint16：1.18 前方块 id 已排到 900+，用 Uint8 会截断成 8 位（318→62） */
    var d=new Uint16Array(CHUNK_SIZE*WORLD_HEIGHT*CHUNK_SIZE);
    var bx=cx*CHUNK_SIZE,bz=cz*CHUNK_SIZE;
    if(worldType==='debug'){
      /* 调试世界：整片石头地板，东南方向 4×4 区块按 8×8 摆出所有方块 */
      var dspots=debugSpots();
      for(var dlz=0;dlz<CHUNK_SIZE;dlz++)for(var dlx=0;dlx<CHUNK_SIZE;dlx++){
        d[(yIdx(0)*CHUNK_SIZE+dlz)*CHUNK_SIZE+dlx]=3;
        if((dlx%2===0)&&(dlz%2===0)){
          var dbid=debugBlockAt(cx,cz,dlx,dlz);
          if(dbid)d[(yIdx(1)*CHUNK_SIZE+dlz)*CHUNK_SIZE+dlx]=dbid;
        }
        /* 非完整方块走廊（世界坐标查表，跨区块也连续） */
        var lb=dspots.get((bx+dlx)+',1,'+(bz+dlz));
        if(lb)d[(yIdx(1)*CHUNK_SIZE+dlz)*CHUNK_SIZE+dlx]=lb;
      }
    }else if(worldType==='flat'){
      for(var lz=0;lz<CHUNK_SIZE;lz++)for(var lx=0;lx<CHUNK_SIZE;lx++){
        d[(yIdx(WORLD_MIN_Y)*CHUNK_SIZE+lz)*CHUNK_SIZE+lx]=7;
        d[(yIdx(WORLD_MIN_Y+1)*CHUNK_SIZE+lz)*CHUNK_SIZE+lx]=2;
        d[(yIdx(WORLD_MIN_Y+2)*CHUNK_SIZE+lz)*CHUNK_SIZE+lx]=2;
        d[(yIdx(WORLD_MIN_Y+3)*CHUNK_SIZE+lz)*CHUNK_SIZE+lx]=1;
      }
    }else{
      if(!terrainCache&&window.MCWorld)terrainCache=MCWorld.create({seed:WORLD_SEED,size:CHUNK_SIZE,height:WORLD_HEIGHT,minY:WORLD_MIN_Y,sea:SEA_LEVEL,worldType:worldType,sample:function(x,z){return tpRaw(x,z);}});
      if(terrainCache)d=terrainCache.fill(cx,cz,{carve:isCave});
      genOres(d,cx,cz);
      var PAD=4;
      for(var wz2=bz-PAD;wz2<bz+CHUNK_SIZE+PAD;wz2++)
        for(var wx2=bx-PAD;wx2<bx+CHUNK_SIZE+PAD;wx2++)tryDec(wx2,wz2,d,cx,cz);
    }
    var modKey=ck(cx,cz),mods=worldMods.get(modKey);
    if(mods){
      for(var mk in mods){
        var parts=mk.split(','),lx=+parts[0],wy=+parts[1],lz=+parts[2];
        if(wy>=WORLD_MIN_Y&&wy<WORLD_MAX_Y)d[(yIdx(wy)*CHUNK_SIZE+lz)*CHUNK_SIZE+lx]=mods[mk];
      }
    }
    return d;
  }
  function hasTree(wx,wz){
    var p=tp(wx,wz);
    if(p.height<=SEA_LEVEL)return false;
    var r=sh(wx,wz,500);
    switch(p.biome){
      case BP:return r<0.010;case BF:return r<0.090;case BD:return r<0.022;
      case BS:return r<0.045;case BM:return(p.height<SEA_LEVEL+50&&r<0.018);
      case BC:return r<0.003;
    }
    return false;
  }
  function hasEarlier(wx,wz){for(var dz=-1;dz<=1;dz++)for(var dx=-1;dx<=1;dx++){if(dx===0&&dz===0)continue;if(dx<0||(dx===0&&dz<0))if(hasTree(wx+dx,wz+dz))return true;}return false;}
  function tryDec(wx,wz,d,cx,cz){
    if(!hasTree(wx,wz))return;
    if(hasEarlier(wx,wz))return;
    var p=tp(wx,wz),gy=p.height;
    if(p.biome===BD)plCactus(wx,gy,wz,d,cx,cz);
    else if(p.biome===BS||p.biome===BM)plSpruce(wx,gy,wz,d,cx,cz);
    else plOak(wx,gy,wz,d,cx,cz);
  }
  function sl(d,cx,cz,wx,wy,wz,v){
    if(wy<WORLD_MIN_Y||wy>=WORLD_MAX_Y)return;
    var lx=wx-cx*CHUNK_SIZE,lz=wz-cz*CHUNK_SIZE;
    if(lx<0||lx>=CHUNK_SIZE||lz<0||lz>=CHUNK_SIZE)return;
    d[(yIdx(wy)*CHUNK_SIZE+lz)*CHUNK_SIZE+lx]=v;
  }
  function plOak(wx,gy,wz,d,cx,cz){var th=4+Math.floor(sh(wx,wz,1000)*3),tt=gy+th;
    for(var y=gy+1;y<=tt;y++)sl(d,cx,cz,wx,y,wz,4);
    var layers=[{y:tt-1,r:2},{y:tt,r:2},{y:tt+1,r:1}];
    for(var L=0;L<layers.length;L++){var layer=layers[L],r=layer.r;
      for(var dx=-r;dx<=r;dx++)for(var dz=-r;dz<=r;dz++){if(Math.abs(dx)===r&&Math.abs(dz)===r)continue;sl(d,cx,cz,wx+dx,layer.y,wz+dz,5);}}}
  function plSpruce(wx,gy,wz,d,cx,cz){var th=5+Math.floor(sh(wx,wz,1100)*3),tt=gy+th;
    for(var y=gy+1;y<=tt;y++)sl(d,cx,cz,wx,y,wz,13);
    sl(d,cx,cz,wx,tt+1,wz,14);
    var pr=[0,1,1,2,2,3,3];
    for(var i=0;i<pr.length;i++){var yy=tt-i;if(yy<=gy)break;var r=pr[i];if(r===0)continue;
      for(var dx=-r;dx<=r;dx++)for(var dz=-r;dz<=r;dz++){if(dx===0&&dz===0)continue;if(Math.abs(dx)===r&&Math.abs(dz)===r)continue;sl(d,cx,cz,wx+dx,yy,wz+dz,14);}}}
  function plCactus(wx,gy,wz,d,cx,cz){var h=1+Math.floor(sh(wx,wz,1200)*3);for(var i=1;i<=h;i++)sl(d,cx,cz,wx,gy+i,wz,12);}

  var FACES=[
    {dir:[1,0,0],corners:[[1,0,0],[1,1,0],[1,1,1],[1,0,1]],uvs:[[0,0],[0,1],[1,1],[1,0]]},
    {dir:[-1,0,0],corners:[[0,0,1],[0,1,1],[0,1,0],[0,0,0]],uvs:[[0,0],[0,1],[1,1],[1,0]]},
    {dir:[0,1,0],corners:[[0,1,1],[1,1,1],[1,1,0],[0,1,0]],uvs:[[0,0],[1,0],[1,1],[0,1]]},
    {dir:[0,-1,0],corners:[[0,0,0],[1,0,0],[1,0,1],[0,0,1]],uvs:[[0,0],[1,0],[1,1],[0,1]]},
    {dir:[0,0,1],corners:[[1,0,1],[1,1,1],[0,1,1],[0,0,1]],uvs:[[0,0],[0,1],[1,1],[1,0]]},
    {dir:[0,0,-1],corners:[[0,0,0],[0,1,0],[1,1,0],[1,0,0]],uvs:[[0,0],[0,1],[1,1],[1,0]]}
  ];
  function faceAO(x,y,z,fi){
    var f=FACES[fi],n=f.dir;
    var ax=0,ay=0,az=0,bx=0,by=0,bz=0;
    if(n[0]!==0){ay=1;bz=1;}else if(n[1]!==0){ax=1;bz=1;}else{ax=1;by=1;}
    var ox=x+n[0],oy=y+n[1],oz=z+n[2],out=[0,0,0,0];
    for(var i=0;i<4;i++){
      var c=f.corners[i],dirA,dirB;
      if(n[0]!==0){dirA=c[1]===0?-1:1;dirB=c[2]===0?-1:1;}
      else if(n[1]!==0){dirA=c[0]===0?-1:1;dirB=c[2]===0?-1:1;}
      else{dirA=c[0]===0?-1:1;dirB=c[1]===0?-1:1;}
      var s1x=ox+ax*dirA,s1y=oy+ay*dirA,s1z=oz+az*dirA;
      var s2x=ox+bx*dirB,s2y=oy+by*dirB,s2z=oz+bz*dirB;
      var ccx=s1x+bx*dirB,ccy=s1y+by*dirB,ccz=s1z+bz*dirB;
      var a1=isOcc(s1x,s1y,s1z)?1:0,a2=isOcc(s2x,s2y,s2z)?1:0,ac=isOcc(ccx,ccy,ccz)?1:0;
      out[i]=(a1&&a2)?0:(3-(a1+a2+ac));
    }
    return out;
  }
  function aoL(ao){return 0.48+(ao/3)*0.52;}

  /* ═══ Three.js ═══ */
  var scene=new THREE.Scene();
  scene.background=new THREE.Color(0x87ceeb);
  scene.fog=new THREE.Fog(0x9fd4f0,22,58);
  var camera=new THREE.PerspectiveCamera(settings.fov,window.innerWidth/window.innerHeight,0.05,500);
  camera.rotation.order='YXZ';scene.add(camera);
  var renderer=new THREE.WebGLRenderer({antialias:false,powerPreference:'high-performance'});
  renderer.setPixelRatio(Math.min(window.devicePixelRatio,1.5));
  renderer.setSize(window.innerWidth,window.innerHeight);
  renderer.domElement.id='game3d';renderer.domElement.style.display='block';
  document.body.insertBefore(renderer.domElement,document.body.firstChild);
  window.addEventListener('resize',function(){
    camera.aspect=window.innerWidth/window.innerHeight;
    camera.updateProjectionMatrix();renderer.setSize(window.innerWidth,window.innerHeight);
  });

  var hemiLight=new THREE.HemisphereLight(0xe8f4ff,0x6a5a48,0.90);scene.add(hemiLight);
  var sunLight=new THREE.DirectionalLight(0xfff5e0,0.55);
  sunLight.position.set(0.7,1.2,0.45);scene.add(sunLight);
  var fillLight=new THREE.DirectionalLight(0xbfd4ff,0.16);
  fillLight.position.set(-0.6,0.4,-0.7);scene.add(fillLight);
  var ambientLight=new THREE.AmbientLight(0xffffff,0.12);scene.add(ambientLight);

  /* ═══ 昼夜循环：0=午夜 0.25=日出 0.5=正午 0.75=日落 ═══ */
  var worldTime=0.30;
  var DAY_LENGTH=900;          /* 一整天 15 分钟 */
  var SKY_DAY=new THREE.Color(0x87ceeb),SKY_DUSK=new THREE.Color(0xe8895a),SKY_NIGHT=new THREE.Color(0x0a1024);
  var FOG_DAY=new THREE.Color(0x9fd4f0),FOG_DUSK=new THREE.Color(0xc98a63),FOG_NIGHT=new THREE.Color(0x0b1228);
  var FOG_WATER=new THREE.Color(0x1d5f9e);
  var underwater=false;
  var _skyC=new THREE.Color(),_fogC=new THREE.Color();
  function updateDayNight(dt){
    worldTime=(worldTime+dt/DAY_LENGTH)%1;
    var ang=(worldTime-0.25)*Math.PI*2;
    var sy=Math.sin(ang),sx=Math.cos(ang);
    var R=150,cx=player.pos.x,cz=player.pos.z;
    if(sunMesh){sunMesh.position.set(cx+sx*R,sy*R*0.85+10,cz-sx*40);}
    if(sunGlow){sunGlow.position.copy(sunMesh.position);}
    /* 亮度：太阳低于地平线后迅速变暗 */
    var dayAmt=Math.max(0,Math.min(1,(sy+0.20)/0.55));
    var duskAmt=Math.max(0,1-Math.abs(sy)*3.0);
    _skyC.copy(SKY_NIGHT).lerp(SKY_DAY,dayAmt);
    if(duskAmt>0)_skyC.lerp(SKY_DUSK,duskAmt*0.6);
    scene.background.copy(_skyC);
    _fogC.copy(FOG_NIGHT).lerp(FOG_DAY,dayAmt);
    if(duskAmt>0)_fogC.lerp(FOG_DUSK,duskAmt*0.55);
    /* 水下：换成偏青的深蓝，并把视距压到二十格出头 */
    if(underwater)_fogC.lerp(FOG_WATER,0.9);
    scene.fog.color.copy(_fogC);
    scene.fog.near=underwater?1.2:22;
    scene.fog.far=underwater?21:58;
    var bright=0.65+settings.brightness/100*0.7;
    hemiLight.intensity=(0.16+0.74*dayAmt)*bright;
    sunLight.intensity=(0.05+0.50*dayAmt)*bright;
    fillLight.intensity=(0.04+0.12*dayAmt)*bright;
    ambientLight.intensity=(0.04+0.08*dayAmt)*bright;
    if(sunLight){sunLight.position.set(cx+sx*70,sy*90+8,cz-sx*20);}
    /* 太阳落山后换成偏冷的月亮色 */
    if(sunMesh&&sunMesh.material){
      sunMesh.material.color.setHex(dayAmt>0.35?0xffdd66:0xdfe8ff);
    }
  }
  var sunMesh=new THREE.Mesh(new THREE.SphereGeometry(6,16,16),new THREE.MeshBasicMaterial({color:0xffdd66,fog:false}));
  sunMesh.visible=false;scene.add(sunMesh);
  var sunGlow=new THREE.Mesh(new THREE.SphereGeometry(12,16,16),new THREE.MeshBasicMaterial({color:0xffdd88,transparent:true,opacity:0.3,depthWrite:false,fog:false}));
  sunGlow.visible=false;scene.add(sunGlow);
  var cloudPlane=null;
  (function(){
    var c=document.createElement('canvas');c.width=512;c.height=512;
    var g=c.getContext('2d');
    for(var i=0;i<80;i++){
      var x=Math.random()*512,y=Math.random()*512,r=15+Math.random()*35;
      var grad=g.createRadialGradient(x,y,0,x,y,r);
      grad.addColorStop(0,'rgba(255,255,255,0.95)');
      grad.addColorStop(0.6,'rgba(255,255,255,0.5)');
      grad.addColorStop(1,'rgba(255,255,255,0)');
      g.fillStyle=grad;g.beginPath();g.arc(x,y,r,0,Math.PI*2);g.fill();
    }
    var tex=new THREE.CanvasTexture(c);
    tex.wrapS=tex.wrapT=THREE.RepeatWrapping;tex.repeat.set(3,3);
    cloudPlane=new THREE.Mesh(new THREE.PlaneGeometry(400,400),
      new THREE.MeshBasicMaterial({map:tex,transparent:true,opacity:0.55,depthWrite:false,side:THREE.DoubleSide}));
    cloudPlane.rotation.x=-Math.PI/2;
    cloudPlane.position.y=WORLD_MAX_Y-10;
    cloudPlane.visible=false;
    scene.add(cloudPlane);
  })();
  function applyBrightness(){
    if(cloudPlane)cloudPlane.visible=!!settings.showClouds;
    sunMesh.visible=!!settings.showSun;sunGlow.visible=!!settings.showSun;
  }
  function applyRenderScale(){
    renderer.setPixelRatio(Math.min(window.devicePixelRatio||1,2)*(settings.renderScale/100));
    renderer.setSize(window.innerWidth,window.innerHeight);
  }
  applyRenderScale();
  var atlasTexture=new THREE.CanvasTexture(atlasCanvas);
  atlasTexture.magFilter=THREE.NearestFilter;atlasTexture.minFilter=THREE.NearestFilter;
  atlasTexture.generateMipmaps=false;
  atlasTexture.wrapS=THREE.ClampToEdgeWrapping;atlasTexture.wrapT=THREE.ClampToEdgeWrapping;
  /* ★ alphaTest：方块贴图里有大量全透明像素（火把、锁链、告示牌、花草、玻璃板…），
     不剔除就会渲染成黑边/黑块——这是「不完整方块黑边」的根因。 */
  var blockMaterial=new THREE.MeshLambertMaterial({
    map:atlasTexture,side:THREE.FrontSide,vertexColors:true,alphaTest:0.5
  });
  /* 红石装饰（线/火把/拉杆）：不发光材质按顶点色手调亮度，双面 + 透明裁剪 */
  var decorMaterial=new THREE.MeshBasicMaterial({
    map:atlasTexture,side:THREE.DoubleSide,vertexColors:true,
    transparent:true,alphaTest:0.08,depthWrite:true
  });
  /* 水：半透明、不写深度，从里从外都能看见 */
  /* 水：半透明、双面（水下能看到水面）、不写深度避免自遮挡 */
  var waterMaterial=new THREE.MeshLambertMaterial({
    map:atlasTexture,side:THREE.DoubleSide,vertexColors:true,
    transparent:true,opacity:0.75,depthWrite:false
  });

  /* ═══ 原版材质贴图 ═══
     从 26.3 客户端资源包里抽出的 16×16 方块贴图（assets/mc-textures/），
     按图集格号覆盖上面的程序化纹理。加载失败就保留程序化纹理，不影响进游戏。 */
  var TEX_FILES={
    0:'grass_block_top',1:'grass_block_side',2:'dirt',3:'stone',4:'oak_log',5:'oak_log_top',
    6:'oak_leaves',7:'sand',8:'bedrock',9:'oak_planks',10:'bricks',11:'snow',
    12:'grass_block_snow',13:'sandstone_top',14:'sandstone',15:'cactus_side',16:'cactus_top',
    17:'spruce_log',18:'spruce_log_top',19:'spruce_leaves',20:'ice',21:'deepslate',
    22:'coal_ore',23:'iron_ore',24:'gold_ore',25:'diamond_ore',26:'lapis_ore'
  };
  /* ★ 原版模型：从 jar 的 blockstates/models 解析出来的 elements 与逐面 UV，
     有模型的方块直接按模型画（形状与贴图都对得上原版），没有再回退到形状推断 */
  var MODELS=(window.MC_MODELS||{});
  /* 合并脚本生成的 1.18 前物品纹理（方块纹理 + item_ 前缀的物品纹理） */
  if(window.MC_TEX){for(var _tk in MC_TEX)TEX_FILES[_tk]=MC_TEX[_tk];}
  /* 反查表：贴图名 → 图集格号（红石粉、灯亮等需要按名字取格） */
  var TILE_OF={};
  for(var _tk2 in TEX_FILES)TILE_OF[TEX_FILES[_tk2]]=Number(_tk2);
  /* 红石灯·亮：优先原版 redstone_lamp_on，缺图就退回灭灯贴图 */
  var LAMP_ON_TILE=TILE_OF['redstone_lamp_on'];
  if(LAMP_ON_TILE===undefined)LAMP_ON_TILE=TILE_OF['redstone_lamp'];
  if(LAMP_ON_TILE===undefined)LAMP_ON_TILE=226;
  BLOCKS[34].top=BLOCKS[34].side=BLOCKS[34].bottom=LAMP_ON_TILE;

  /* ═══════════════════════════════════════════════════
     ★ 活塞：放置时按玩家视线记朝向，通电伸出、断电缩回；
       粘性活塞缩回时把推出去的方块拉回来（最多推 12 格）
     ═══════════════════════════════════════════════════ */
  var pistonState=new Map(),pistonSet=new Set();
  /* 活塞朝向就用统一的 bOrient 表，不再单独维护一张 Map */
  function pistonFacingGet(x,y,z){return orientAt(x,y,z);}
  var PISTON_ID=0,STICKY_ID=0;
  (function(){
    for(var _k in BLOCKS){
      var _b=BLOCKS[_k],_e=_b.eng;
      if(_e==='piston'||_e==='sticky_piston'){
        /* 数据里的 e 字段可能因贴图名回落而重名（粘性活塞曾写成 piston），按中文名兜底 */
        if(_e==='sticky_piston'||/黏性活塞|粘性活塞/.test(_b.name))STICKY_ID=Number(_k);
        else PISTON_ID=Number(_k);
      }
    }
    var _t=TILE_OF['piston_top'];
    if(_t===undefined)_t=TILE_OF['piston_top_sticky'];
    if(_t===undefined)_t=TILE_OF['piston_side'];
    if(_t===undefined)_t=BLOCKS[PISTON_ID]?BLOCKS[PISTON_ID].side:0;
    BLOCKS[PISTON_HEAD_ID]={name:'活塞头',eng:'piston_head',top:_t,side:_t,bottom:_t,cat:'redstone'};
    /* 活塞头基准姿态：1/4 薄板贴在 +Z 末端，朝其他方向时由 shapeAt 旋转 */
    SHAPES[PISTON_HEAD_ID]=shBoxes([[0,0,0.75,1,1,1]]);
    /* 粘性活塞正面是单独的贴图（带黏液），原版就是两张 */
    var _st=TILE_OF['piston_top_sticky'];
    if(_st!==undefined&&BLOCKS[STICKY_ID])BLOCKS[STICKY_ID].top=_st;
  })();
  function facingFromLook(){
    var d=getLook(),ax=Math.abs(d.x),ay=Math.abs(d.y),az=Math.abs(d.z);
    if(ay>=ax&&ay>=az)return d.y>0?2:3;
    if(ax>=az)return d.x>0?0:1;
    return d.z>0?4:5;
  }
  /* 放置时的朝向：六向按视线方向，四向只取水平分量（正面朝玩家看的那一侧） */
  function placeOrient(bid){
    var kind=orientKindOf(bid);
    if(kind===0)return undefined;
    if(kind===2)return facingFromLook();
    var d=getLook();
    return Math.abs(d.x)>=Math.abs(d.z)?(d.x>0?0:1):(d.z>0?4:5);
  }
  /* 数据里有重复的活塞条（旧手写 320 的 e 被贴图名回落写成了 piston），
     按名字兜底，别让「粘性活塞」少了回拉功能 */
  function isPistonLike(b){
    var d=BLOCKS[b];
    return !!(d&&(d.eng==='piston'||d.eng==='sticky_piston'));
  }
  function isStickyPiston(b){
    if(b===STICKY_ID)return true;
    var d=BLOCKS[b];
    return !!(d&&/黏性活塞|粘性活塞/.test(d.name));
  }
  function pistonPushable(b){
    if(b===0||isWaterId(b))return true;
    if(isPistonLike(b)||b===PISTON_HEAD_ID)return false;
    if(b===7)return false;
    return true;
  }
  function pistonPoweredAt(x,y,z){
    if(directSourcePower(x,y,z)>0)return true;
    for(var i=0;i<6;i++){
      var nx=x+DIRS[i][0],ny=y+DIRS[i][1],nz=z+DIRS[i][2];
      if(getBlock(nx,ny,nz)===30&&(wirePower.get(rsKey(nx,ny,nz))||0)>0)return true;
    }
    return false;
  }
  function extendPiston(x,y,z,d){
    var dir=DIRS[d],tx=x+dir[0],ty=y+dir[1],tz=z+dir[2];
    var cur=getBlock(tx,ty,tz),moved=[];
    if(cur!==0&&!isWaterId(cur)){
      var cx=tx,cy=ty,cz=tz;
      while(true){
        var b=getBlock(cx,cy,cz);
        if(b===0||isWaterId(b))break;
        if(!pistonPushable(b))return false;
        moved.push([cx,cy,cz,b]);
        if(moved.length>12)return false;
        cx+=dir[0];cy+=dir[1];cz+=dir[2];
      }
      for(var i=moved.length-1;i>=0;i--){
        var m=moved[i];
        var od=bOrient.get(oKey(m[0],m[1],m[2]));
        setBlock(m[0]+dir[0],m[1]+dir[1],m[2]+dir[2],m[3]);
        if(od!==undefined)setOrient(m[0]+dir[0],m[1]+dir[1],m[2]+dir[2],od);
        setBlock(m[0],m[1],m[2],0);
        markDirty(m[0],m[2]);markDirty(m[0]+dir[0],m[2]+dir[2]);
      }
    }
    setBlock(tx,ty,tz,PISTON_HEAD_ID);
    setOrient(tx,ty,tz,d);
    markDirty(tx,tz);markDirty(tx+dir[0],tz+dir[2]);
    pistonState.set(x+','+y+','+z,{ext:true,pulled:moved.length>0});
    sfx('click',0.7);
    return true;
  }
  function retractPiston(x,y,z,d){
    var dir=DIRS[d],tx=x+dir[0],ty=y+dir[1],tz=z+dir[2];
    if(getBlock(tx,ty,tz)===PISTON_HEAD_ID){
      setBlock(tx,ty,tz,0);
      setOrient(tx,ty,tz,undefined);
    }
    var st=pistonState.get(x+','+y+','+z);
    if(isStickyPiston(getBlock(x,y,z))&&st&&st.pulled){
      var bx=tx+dir[0],by=ty+dir[1],bz=tz+dir[2];
      var bb=getBlock(bx,by,bz);
      if(bb!==0&&!isWaterId(bb)&&pistonPushable(bb)){
        var od=bOrient.get(oKey(bx,by,bz));
        setBlock(tx,ty,tz,bb);setBlock(bx,by,bz,0);
        if(od!==undefined)setOrient(tx,ty,tz,od);
        markDirty(tx,tz);markDirty(bx,bz);
      }
    }
    pistonState.set(x+','+y+','+z,{ext:false,pulled:false});
    markDirty(tx,tz);
    sfx('click',0.7);
  }
  function pistonTick(){
    if(!pistonSet.size)return;
    pistonSet.forEach(function(key){
      var p=key.split(','),x=+p[0],y=+p[1],z=+p[2];
      var b=getBlock(x,y,z);
      if(!isPistonLike(b)){pistonSet.delete(key);pistonState.delete(key);return;}
      var d=orientAt(x,y,z);
      var st=pistonState.get(key)||{ext:false,pulled:false};
      var pw=pistonPoweredAt(x,y,z);
      if(pw&&!st.ext)extendPiston(x,y,z,d);
      else if(!pw&&st.ext)retractPiston(x,y,z,d);
    });
  }
  (function loadVanillaTextures(){
    /* 这些在原版里是灰度图，靠运行时按生物群系染色；
       这里直接乘上平原的草色/树叶色，否则地面会渲成灰白 */
    var LEAF_TINTS={
      grass_block_top:'#91bd59',oak_leaves:'#77ab2f',spruce_leaves:'#619961',
      birch_leaves:'#80a755',jungle_leaves:'#4caf50',acacia_leaves:'#67b368',
      dark_oak_leaves:'#77ab2f',azalea_leaves:'#77ab2f',flowering_azalea_leaves:'#8ac65b'
    };
    Object.keys(TEX_FILES).forEach(function(ti){
      var img=new Image();
      img.onload=function(){
        dt(Number(ti),function(g){
          g.imageSmoothingEnabled=false;
          g.clearRect(0,0,TILE_PX,TILE_PX);
          g.drawImage(img,0,0,TILE_PX,TILE_PX);
          var tint=LEAF_TINTS[TEX_FILES[ti]];
          if(tint){
            g.globalCompositeOperation='multiply';
            g.fillStyle=tint;
            g.fillRect(0,0,TILE_PX,TILE_PX);
            g.globalCompositeOperation='source-over';
          }
        });
        atlasTexture.needsUpdate=true;
        ICON_DIRTY=true;
      };
      img.onerror=function(){ /* 缺图就用程序化纹理兜底 */ };
      /* ★ 优先用内联 dataURL：file:// 双击打开时外部 png 会污染 canvas，
         WebGL 上传直接报 SecurityError，整个世界黑块。dataURL 不受影响。 */
      img.src=(window.MC_TEX_B64&&MC_TEX_B64[TEX_FILES[ti]])||'../assets/mc-textures/'+TEX_FILES[ti]+'.png';
    });
  })();

  function buildChunkGeo(cx,cz){
    var data=chunkData.get(ck(cx,cz));
    if(!data)return null;
    var chC=data;
    var chXP=chunkData.get(ck(cx+1,cz));
    var chXN=chunkData.get(ck(cx-1,cz));
    var chZP=chunkData.get(ck(cx,cz+1));
    var chZN=chunkData.get(ck(cx,cz-1));
    function getL(lx,ay,lz){
      if(ay<0||ay>=WORLD_HEIGHT)return 0;
      if(lx>=0&&lx<CHUNK_SIZE&&lz>=0&&lz<CHUNK_SIZE)return chC[(ay*CHUNK_SIZE+lz)*CHUNK_SIZE+lx];
      if(lx>=CHUNK_SIZE&&lz>=0&&lz<CHUNK_SIZE)return chXP?chXP[(ay*CHUNK_SIZE+lz)*CHUNK_SIZE+(lx-CHUNK_SIZE)]:0;
      if(lx<0&&lz>=0&&lz<CHUNK_SIZE)return chXN?chXN[(ay*CHUNK_SIZE+lz)*CHUNK_SIZE+(lx+CHUNK_SIZE)]:0;
      if(lz>=CHUNK_SIZE&&lx>=0&&lx<CHUNK_SIZE)return chZP?chZP[(ay*CHUNK_SIZE+(lz-CHUNK_SIZE))*CHUNK_SIZE+lx]:0;
      if(lz<0&&lx>=0&&lx<CHUNK_SIZE)return chZN?chZN[(ay*CHUNK_SIZE+(lz+CHUNK_SIZE))*CHUNK_SIZE+lx]:0;
      return 0;
    }
    /* ★ 红石装饰几何：以中心+半尺寸推一个盒子（复用 FACES 的面序与 UV） */
    function pushBox(g,px,py,pz,hx,hy,hz,tile,r,gc,bb){
      var cc=tile%ATLAS_COLS,cr=Math.floor(tile/ATLAS_COLS);
      for(var f=0;f<6;f++){
        var face=FACES[f],vs=g.vc;
        for(var k=0;k<4;k++){
          var q=face.corners[k];
          g.pos.push(px+(q[0]-0.5)*2*hx,py+(q[1]-0.5)*2*hy,pz+(q[2]-0.5)*2*hz);
          g.nor.push(face.dir[0],face.dir[1],face.dir[2]);
        }
        for(var u=0;u<4;u++)g.uvs.push((cc+face.uvs[u][0])*invC,(rowOff-cr+face.uvs[u][1])*invR);
        for(var c2=0;c2<4;c2++)g.col.push(r,gc,bb);
        g.idx.push(vs,vs+1,vs+2,vs,vs+2,vs+3);
        g.vc+=4;
      }
    }
    /* 贴地四边形（用于红石粉）：x0..x1 / z0..z1 为方块内 0~1 坐标。
       swapUV=1 时把贴图 u/v 对调（原版 line0 是竖向条带，用旋转 UV 得到横向） */
    function pushFlat(g,ox,oy,oz,x0,z0,x1,z1,tile,r,gc,bb,u0,u1,v0,v1,swapUV){
      var cc=tile%ATLAS_COLS,cr=Math.floor(tile/ATLAS_COLS);
      var vs=g.vc;
      var pts=[[x0,z1,u0,v0],[x1,z1,u1,v0],[x1,z0,u1,v1],[x0,z0,u0,v1]];
      for(var k=0;k<4;k++){
        g.pos.push(ox+pts[k][0],oy,oz+pts[k][1]);
        g.nor.push(0,1,0);
        var uu=swapUV?pts[k][3]:pts[k][2],vv=swapUV?pts[k][2]:pts[k][3];
        g.uvs.push((cc+uu)*invC,(rowOff-cr+vv)*invR);
        g.col.push(r,gc,bb);
      }
      g.idx.push(vs,vs+1,vs+2,vs,vs+2,vs+3);g.vc+=4;
    }
    /* 红石粉要不要朝这个方向连线（原版简化：线/元件/上方一格） */
    function wireLinked(wx,wy,wz,dx,dz){
      var nb=getBlock(wx+dx,wy,wz+dz);
      if(nb===30||nb===31||nb===32||nb===33)return true;         /* 线 / 火把 / 拉杆 */
      if(nb===318||nb===317||nb===186||nb===34)return true;      /* 灯 / 红石块 */
      var up=getBlock(wx+dx,wy+1,wz+dz);
      if(up===30||up===31||up===33)return true;                  /* 上一格是线或火把 → 爬坡 */
      return false;
    }
    function pushDecor(g,b,wx,wy,wz){
      if(b===30){
        /* 红石粉：原版 dot / line0 / line1 三张贴图贴地拼，强度只影响颜色（暗红→亮红） */
        var pw=wirePower.get(wx+','+wy+','+wz)||0;
        var wc=0.32+0.68*(pw/15);
        var y=wy+0.063;
        var dot=TILE_OF['redstone_dust_dot'],l0=TILE_OF['redstone_dust_line0'],l1=TILE_OF['redstone_dust_line1'];
        if(dot===undefined)dot=294;
        if(l0===undefined)l0=dot;
        if(l1===undefined)l1=dot;
        /* 中心点（十字） */
        pushFlat(g,wx,y,wz,0,0,1,1,dot,wc,0,0,0,1,0,1,0);
        /* 四向连线：半格范围由几何裁剪，UV 始终取整张——
           line0 是竖向条带，东西向用时把 UV 旋转 90° 才变成横向 */
        var dirs=[[1,0],[-1,0],[0,1],[0,-1]];
        for(var di=0;di<4;di++){
          var dx=dirs[di][0],dz=dirs[di][1];
          if(!wireLinked(wx,wy,wz,dx,dz))continue;
          var yy=y+0.0004*(di+1);   /* 微错位，避免同深度 z-fighting */
          if(dz===0){
            var x0=dx>0?0.5:0,x1=dx>0?1:0.5;
            pushFlat(g,wx,yy,wz,x0,0,x1,1,l0,wc,0,0,0,1,0,1,1);
          }else{
            var z0=dz>0?0.5:0,z1=dz>0?1:0.5;
            pushFlat(g,wx,yy,wz,0,z0,1,z1,l0,wc,0,0,0,1,0,1,0);
          }
        }
      }else if(b===31){
        /* 红石火把：细柱 */
        pushBox(g,wx+0.5,wy+0.30,wz+0.5,0.06,0.30,0.06,242,1,1,1);
      }else{
        /* 拉杆：底座 + 立杆，开时杆染红 */
        var on=(b===33);
        pushBox(g,wx+0.5,wy+0.06,wz+0.5,0.14,0.06,0.14,241,0.9,0.9,0.9);
        pushBox(g,wx+0.5,wy+0.28,wz+0.5,0.045,0.17,0.045,241,on?1:0.55,on?0.45:0.55,on?0.4:0.55);
      }
    }
    /* ★ 通用四边形（局部箱体/十字面片用） */
    function pushQuad(g,pts,tile,uv,lit,flip){
      var cc=tile%ATLAS_COLS,cr=Math.floor(tile/ATLAS_COLS);
      var vs=g.vc,i;
      if(flip){
        for(i=3;i>=0;i--){
          g.pos.push(pts[i][0],pts[i][1],pts[i][2]);
          g.nor.push(-pts[i][3],-pts[i][4],-pts[i][5]);
          g.uvs.push((cc+uv[i][0])*invC,(rowOff-cr+uv[i][1])*invR);
          g.col.push(lit,lit,lit);
        }
      }else{
        for(i=0;i<4;i++){
          g.pos.push(pts[i][0],pts[i][1],pts[i][2]);
          g.nor.push(pts[i][3],pts[i][4],pts[i][5]);
          g.uvs.push((cc+uv[i][0])*invC,(rowOff-cr+uv[i][1])*invR);
          g.col.push(lit,lit,lit);
        }
      }
      g.idx.push(vs,vs+1,vs+2,vs,vs+2,vs+3);g.vc+=4;
    }
    /* 不透明整块（只有整块才遮挡邻面） */
    function opqB(b){return b!==0&&!isWaterId(b)&&!isDecorId(b)&&shapeOf(b).t==='full';}
    /* ★ 面 UV：把贴图上「方块上这一小块」取出来。
       以前局部箱体每面都贴整张图，半砖会显示成被压扁的整张贴图；
       按箱体在面内的位置裁 UV 之后，半砖/栅栏/地毯显示的就是贴图里对应的那条。
       栅栏/墙做得比 1 格高，超出的部分夹回 0..1，免得采到图集里隔壁方块。 */
    function faceUVat(fi,x,y,z){
      var u,v;
      if(fi===0){u=z;v=y;}          /* +X */
      else if(fi===1){u=1-z;v=y;}   /* -X */
      else if(fi===2){u=x;v=1-z;}   /* +Y */
      else if(fi===3){u=x;v=z;}     /* -Y */
      else if(fi===4){u=1-x;v=y;}   /* +Z */
      else{u=x;v=y;}                /* -Z */
      if(u<0)u=0;else if(u>1)u=1;
      if(v<0)v=0;else if(v>1)v=1;
      return [u,v];
    }
    /* 正面有独立贴图的方块（活塞推面这类）：按朝向换图，其余方块照旧 */
    var FACE_FRONT={'piston':1,'sticky_piston':1,'piston_head':1,
      'dispenser':1,'dropper':1,'observer':1,'carved_pumpkin':1,'jack_o_lantern':1};
    function faceTileOf(def,b,fi,wx,wy,wz){
      var front=(def.front!==undefined&&def.front!==null)?def.front:null;
      if(orientKindOf(b)===0||(front===null&&!FACE_FRONT[def.eng]))
        return (fi===2)?def.top:(fi===3)?def.bottom:def.side;
      var d=orientAt(wx,wy,wz);
      if(fi===d)return (front!==null)?front:def.top;
      if(fi===(d^1))return def.bottom||def.top;
      return def.side;
    }
    /* 局部箱体方块：台阶/楼梯/栅栏/地毯/雪层… */
    /* 贴图是不是「整格展开图」：
       半砖/楼梯/栅栏/墙/地毯/雪/铁栏杆这类贴图本来就是铺满整格的，按箱体裁 UV 才对；
       铁砧/箱子/床/告示牌/炼药锅这些贴图是「一个物件的图案」，裁了会把透明边角拉进来，
       反而出现黑点与乱纹，所以它们保持整张贴过去。 */
    var TILED_UV={'snow':1,'dirt_path':1,'farmland':1,'soul_sand':1,'rail':1,
      'powered_rail':1,'detector_rail':1,'activator_rail':1,'iron_bars':1};
    function uvCropped(eng){
      if(!eng)return false;
      if(TILED_UV[eng])return true;
      return /(_carpet|_slab|_stairs|_fence_gate|_fence|_wall|_pane)$/.test(eng);
    }
    function pushPartial(g,b,wx,wy,wz,def){
      var sh=shapeAt(b,wx,wy,wz);
      /* 形状可能被坐标决定（门的上半格不渲染、活塞头按朝向），这里要再确认一次 */
      if(sh.t!=='boxes'||!sh.b)return;
      var boxes=sh.b, crop=uvCropped(def.eng);
      for(var i=0;i<boxes.length;i++){
        var q=boxes[i],cull=[0,0,0,0,0,0];
        if(q[0]<=0&&opqB(getBlock(wx-1,wy,wz)))cull[1]=1;
        if(q[3]>=1&&opqB(getBlock(wx+1,wy,wz)))cull[0]=1;
        if(q[1]<=0&&opqB(getBlock(wx,wy-1,wz)))cull[3]=1;
        if(q[4]>=1&&opqB(getBlock(wx,wy+1,wz)))cull[2]=1;
        if(q[2]<=0&&opqB(getBlock(wx,wy,wz-1)))cull[5]=1;
        if(q[5]>=1&&opqB(getBlock(wx,wy,wz+1)))cull[4]=1;
        var x0=wx+q[0],y0=wy+q[1],z0=wz+q[2],x1=wx+q[3],y1=wy+q[4],z1=wz+q[5];
        for(var f=0;f<6;f++){
          if(cull[f])continue;
          var face=FACES[f],tile=faceTileOf(def,b,f,wx,wy,wz);
          var lit=(f===2)?1:(f===3)?0.62:0.84;
          var pts=[],uvs=[];
          for(var k=0;k<4;k++){
            var c=face.corners[k];
            var px=c[0]?q[3]:q[0],py=c[1]?q[4]:q[1],pz=c[2]?q[5]:q[2];
            pts.push([c[0]?x1:x0,c[1]?y1:y0,c[2]?z1:z0,face.dir[0],face.dir[1],face.dir[2]]);
            uvs.push(crop?faceUVat(f,px,py,pz):face.uvs[k]);
          }
          pushQuad(g,pts,tile,uvs,lit,0);
        }
      }
    }
    /* ★ 原版模型渲染：elements 坐标是 1/16 格，逐面 UV 是原版 0..16 坐标。
       v 方向要翻：原版 uv 的 v 从上往下，three.js 的 v=0 在贴图底部。
       cullface 只在「该面正好贴着方块边界」且邻居是不透明整块时才剔除。 */
    function modelFaceCulled(fi,q,wx,wy,wz){
      if(fi===0)return q[3]>=0.999&&opqB(getBlock(wx+1,wy,wz));
      if(fi===1)return q[0]<=0.001&&opqB(getBlock(wx-1,wy,wz));
      if(fi===2)return q[4]>=0.999&&opqB(getBlock(wx,wy+1,wz));
      if(fi===3)return q[1]<=0.001&&opqB(getBlock(wx,wy-1,wz));
      if(fi===4)return q[5]>=0.999&&opqB(getBlock(wx,wy,wz+1));
      return q[2]<=0.001&&opqB(getBlock(wx,wy,wz-1));
    }
    function pushModel(g,els,b,wx,wy,wz){
      var d=orientAt(wx,wy,wz);
      for(var i=0;i<els.length;i++){
        var e=els[i];
        var q=[e[0]/16,e[1]/16,e[2]/16,e[3]/16,e[4]/16,e[5]/16];
        if(d!==ORIENT_DEFAULT)q=rotBox(q,d);
        var X0=wx+q[0],Y0=wy+q[1],Z0=wz+q[2],X1=wx+q[3],Y1=wy+q[4],Z1=wz+q[5];
        var fl=e[6];
        for(var fj=0;fj<fl.length;fj++){
          var fc=fl[fj],fi=fc[0];
          if(fc[6]&&modelFaceCulled(fi,q,wx,wy,wz))continue;
          var F=FACES[fi],tile=fc[5],u1=fc[1],v1=fc[2],u2=fc[3],v2=fc[4];
          /* 少数模型的贴图是「名字」而不是格号（床、营火、炼药台…），
             以前直接拿去算模运算会得到 NaN，那一整面就渲染成乱码/不可见 */
          if(typeof tile!=='number'){
            var _bt=TILE_OF[tile],_bd=BLOCKS[b];
            tile=(_bt!==undefined)?_bt:(_bd?_bd.side:0);
          }
          var lit=(fi===2)?1:(fi===3)?0.62:0.84;
          var pts=[],uvs=[];
          for(var k=0;k<4;k++){
            var c=F.corners[k],a=F.uvs[k][0],bb=F.uvs[k][1];
            pts.push([c[0]?X1:X0,c[1]?Y1:Y0,c[2]?Z1:Z0,F.dir[0],F.dir[1],F.dir[2]]);
            uvs.push([(u1+a*(u2-u1))/16, 1-((v2-bb*(v2-v1))/16)]);
          }
          pushQuad(g,pts,tile,uvs,lit,0);
        }
      }
    }
    /* 花草：两片十字面片，正反都画 */
    function pushCross(g,def,wx,wy,wz){
      var tile=def.side,a=0.15,b2=0.85,y0=wy,y1=wy+1;
      /* v=0 是贴图底部：底部顶点必须配 v=0，否则花草/作物会上下颠倒（之前就反了） */
      var uv=[[0,0],[1,0],[1,1],[0,1]];
      var q1=[[wx+a,y0,wz+a,0,0,1],[wx+b2,y0,wz+b2,0,0,1],[wx+b2,y1,wz+b2,0,0,1],[wx+a,y1,wz+a,0,0,1]];
      var q2=[[wx+a,y0,wz+b2,0,0,1],[wx+b2,y0,wz+a,0,0,1],[wx+b2,y1,wz+a,0,0,1],[wx+a,y1,wz+b2,0,0,1]];
      pushQuad(g,q1,tile,uv,0.95,0);
      pushQuad(g,q1,tile,uv,0.8,1);
      pushQuad(g,q2,tile,uv,0.95,0);
      pushQuad(g,q2,tile,uv,0.8,1);
    }
    /* 0 = 固体，1 = 水，2 = 红石装饰（线/火把/拉杆）；各自分开出几何 */
    var G=[{pos:[],nor:[],uvs:[],col:[],idx:[],vc:0},{pos:[],nor:[],uvs:[],col:[],idx:[],vc:0},{pos:[],nor:[],uvs:[],col:[],idx:[],vc:0}];
    var invC=1/ATLAS_COLS,invR=1/ATLAS_ROWS,rowOff=ATLAS_ROWS-1;
    var bx=cx*CHUNK_SIZE,bz=cz*CHUNK_SIZE;
    /* 不透明判定：只有整块才遮挡邻面（水/装饰件/花草/台阶都不挡） */
    function opq(b){return b!==0&&!isWaterId(b)&&!isDecorId(b)&&!MODELS[b]&&shapeOf(b).t==='full';}

    for(var ay=0;ay<WORLD_HEIGHT;ay++){
      var wy=ay+WORLD_MIN_Y;
      for(var lz=0;lz<CHUNK_SIZE;lz++){
        for(var lx=0;lx<CHUNK_SIZE;lx++){
          var b=data[(ay*CHUNK_SIZE+lz)*CHUNK_SIZE+lx];
          if(b===0)continue;
          var def=BLOCKS[b];if(!def)continue;
          var isWater=isWaterId(b);

          /* ★ 红石装饰件：不走完整立方体路径，用专门的小模型 */
          if(isDecorId(b)){
            pushDecor(G[2],b,bx+lx,wy,bz+lz);
            continue;
          }
          /* ★ 有原版模型：直接按 jar 里的 elements 与逐面 UV 出几何 */
          var mdl=MODELS[b];
          if(mdl){pushModel(G[0],mdl,b,bx+lx,wy,bz+lz);continue;}
          /* 没模型就按形状分流：花草十字面片 / 局部箱体 / 整块 */
          var shp=shapeOf(b);
          if(shp.t==='none')continue;
          if(shp.t==='cross'){pushCross(G[0],def,bx+lx,wy,bz+lz);continue;}
          if(shp.t==='boxes'){pushPartial(G[0],b,bx+lx,wy,bz+lz,def);continue;}

          var nP=getL(lx+1,ay,lz),nN=getL(lx-1,ay,lz),
              nU=getL(lx,ay+1,lz),nD=getL(lx,ay-1,lz),
              nQ=getL(lx,ay,lz+1),nB=getL(lx,ay,lz-1);
          if(opq(nP)&&opq(nN)&&opq(nU)&&opq(nD)&&opq(nQ)&&opq(nB))continue;

          var wx=bx+lx,wz=bz+lz;

          var cx0=wx+0.5,cy0=wy+0.5,cz0=wz+0.5;
          var ee=isWater?0.996:1;   /* 水面向内收一点，避免和固体面 z-fighting */

          for(var f=0;f<6;f++){
            var nb=(f===0)?nP:(f===1)?nN:(f===2)?nU:(f===3)?nD:(f===4)?nQ:nB;
            /* 固体面被不透明邻居剔除；水和红石装饰件不剔除，否则从侧面看会穿帮 */
            if(opq(nb))continue;
            if(isWater&&isWaterId(nb))continue;

            var face=FACES[f];
            var tile=faceTileOf(def,b,f,wx,wy,wz);
            /* ★ 红石灯：被供电时换亮贴图且全亮（不受 AO 暗化） */
            var litLamp=false;
            if(b===318&&lampPowered(wx,wy,wz)){tile=LAMP_ON_TILE;litLamp=true;}
            var cc=tile%ATLAS_COLS,cr=Math.floor(tile/ATLAS_COLS);
            var ao=litLamp?[3,3,3,3]:faceAO(wx,wy,wz,f);

            var u0=(cc+face.uvs[0][0])*invC,v0=(rowOff-cr+face.uvs[0][1])*invR;
            var u1=(cc+face.uvs[1][0])*invC,v1=(rowOff-cr+face.uvs[1][1])*invR;
            var u2=(cc+face.uvs[2][0])*invC,v2=(rowOff-cr+face.uvs[2][1])*invR;
            var u3=(cc+face.uvs[3][0])*invC,v3=(rowOff-cr+face.uvs[3][1])*invR;

            var c0=face.corners[0],c1=face.corners[1],c2=face.corners[2],c3=face.corners[3];
            var grp=G[isWater?1:0],vs=grp.vc,cs=[c0,c1,c2,c3];
            for(var k=0;k<4;k++){
              var q=cs[k];
              grp.pos.push(cx0+(q[0]-0.5)*ee,cy0+(q[1]-0.5)*ee,cz0+(q[2]-0.5)*ee);
              grp.nor.push(face.dir[0],face.dir[1],face.dir[2]);
            }
            grp.uvs.push(u0,v0,u1,v1,u2,v2,u3,v3);
            var l0=aoL(ao[0]),l1=aoL(ao[1]),l2=aoL(ao[2]),l3=aoL(ao[3]);
            grp.col.push(l0,l0,l0,l1,l1,l1,l2,l2,l2,l3,l3,l3);
            grp.idx.push(vs,vs+1,vs+2,vs,vs+2,vs+3);
            grp.vc+=4;
          }
        }
      }
    }
    function make(g){
      if(!g.vc)return null;
      var geo=new THREE.BufferGeometry();
      geo.setAttribute('position',new THREE.Float32BufferAttribute(g.pos,3));
      geo.setAttribute('normal',new THREE.Float32BufferAttribute(g.nor,3));
      geo.setAttribute('uv',new THREE.Float32BufferAttribute(g.uvs,2));
      geo.setAttribute('color',new THREE.Float32BufferAttribute(g.col,3));
      var IA=g.vc>65535?Uint32Array:Uint16Array;
      geo.setIndex(new THREE.BufferAttribute(new IA(g.idx),1));
      geo.computeBoundingSphere();
      return geo;
    }
    return {solid:make(G[0]),water:make(G[1]),decor:make(G[2])};
  }
  function rebuildChunk(cx,cz){
    var key=ck(cx,cz);var data=chunkData.get(key);if(!data)return;
    var old=chunkMeshes.get(key);
    if(old){
      scene.remove(old);
      old.traverse(function(o){if(o.geometry)o.geometry.dispose();});
      chunkMeshes.delete(key);
    }
    var oldW=waterMeshes.get(key);
    if(oldW){scene.remove(oldW);oldW.geometry.dispose();waterMeshes.delete(key);}
    var oldD=decorMeshes.get(key);
    if(oldD){scene.remove(oldD);oldD.geometry.dispose();decorMeshes.delete(key);}
    var res=buildChunkGeo(cx,cz);
    if(!res||(!res.solid&&!res.water&&!res.decor))return;
    /* 水和固体分成两个对象：半球形的包围球不会互相连累剔除 */
    if(res.solid){
      var mesh=new THREE.Mesh(res.solid,blockMaterial);
      mesh.frustumCulled=true;scene.add(mesh);chunkMeshes.set(key,mesh);
    }
    if(res.water){
      var wm=new THREE.Mesh(res.water,waterMaterial);
      wm.frustumCulled=true;wm.renderOrder=2;
      scene.add(wm);waterMeshes.set(key,wm);
    }
    /* 红石装饰：独立网格，双面 + 透明裁剪（贴地薄片/细柱） */
    if(res.decor){
      var dm=new THREE.Mesh(res.decor,decorMaterial);
      dm.frustumCulled=true;
      scene.add(dm);decorMeshes.set(key,dm);
    }
  }
  function createLoadInd(cx,cz){
    var key=ck(cx,cz);if(loadingIndicators.has(key))return;
    var geo=new THREE.BoxGeometry(CHUNK_SIZE,WORLD_HEIGHT,CHUNK_SIZE);
    var mat=new THREE.MeshBasicMaterial({color:0x8fd94f,wireframe:true,transparent:true,opacity:0.25,depthWrite:false});
    var mesh=new THREE.Mesh(geo,mat);
    mesh.position.set(cx*CHUNK_SIZE+CHUNK_SIZE/2,WORLD_MIN_Y+WORLD_HEIGHT/2,cz*CHUNK_SIZE+CHUNK_SIZE/2);
    mesh.renderOrder=999;scene.add(mesh);loadingIndicators.set(key,mesh);
  }
  function removeLoadInd(cx,cz){
    var key=ck(cx,cz);var mesh=loadingIndicators.get(key);
    if(mesh){scene.remove(mesh);mesh.geometry.dispose();mesh.material.dispose();loadingIndicators.delete(key);}
  }
  function updateLoadAnim(now){
    if(loadingIndicators.size===0)return;
    var pulse=0.15+Math.abs(Math.sin(now*0.003))*0.35;
    loadingIndicators.forEach(function(m){
      m.material.opacity=pulse;
      var s=0.98+Math.sin(now*0.004)*0.02;m.scale.set(s,s,s);
    });
  }

  var lastPCX=null,lastPCZ=null;
  function updateChunks(force,showLoading){
    var pcx=Math.floor(player.pos.x/CHUNK_SIZE),pcz=Math.floor(player.pos.z/CHUNK_SIZE);
    if(!force&&pcx===lastPCX&&pcz===lastPCZ)return;
    lastPCX=pcx;lastPCZ=pcz;
    var need=new Set(),newLoaded=[];
    if(force){
      for(var dx=-LOAD_RADIUS;dx<LOAD_RADIUS;dx++)for(var dz=-LOAD_RADIUS;dz<LOAD_RADIUS;dz++){
        var cx=pcx+dx,cz=pcz+dz,key=ck(cx,cz);need.add(key);
        if(!chunkData.has(key)){
          if(showLoading)createLoadInd(cx,cz);
          chunkData.set(key,genChunk(cx,cz));newLoaded.push([cx,cz]);
        }
      }
    }else{
      var missing=[];
      for(var dx=-LOAD_RADIUS;dx<LOAD_RADIUS;dx++)for(var dz=-LOAD_RADIUS;dz<LOAD_RADIUS;dz++){
        var cx=pcx+dx,cz=pcz+dz,key=ck(cx,cz);need.add(key);
        if(!chunkData.has(key))missing.push([cx,cz,dx*dx+dz*dz]);
      }
      missing.sort(function(a,b){return a[2]-b[2];});
      var budget=Math.max(1,Math.min(3,LOAD_RADIUS));
      for(var mi=0;mi<Math.min(budget,missing.length);mi++){
        var mc=missing[mi];chunkData.set(mc[0]+','+mc[1],genChunk(mc[0],mc[1]));newLoaded.push([mc[0],mc[1]]);
      }
    }
    var unload=[];
    chunkData.forEach(function(_,k){if(!need.has(k))unload.push(k);});
    for(var i=0;i<unload.length;i++){
      var k=unload[i],parts=k.split(',');
      var cx2=parseInt(parts[0],10),cz2=parseInt(parts[1],10);
      dirtyChunks.add(ck(cx2+1,cz2));dirtyChunks.add(ck(cx2-1,cz2));
      dirtyChunks.add(ck(cx2,cz2+1));dirtyChunks.add(ck(cx2,cz2-1));
      chunkData.delete(k);
    var mesh=chunkMeshes.get(k);
    if(mesh){scene.remove(mesh);mesh.traverse(function(o){if(o.geometry)o.geometry.dispose();});chunkMeshes.delete(k);}
    var wm=waterMeshes.get(k);
    if(wm){scene.remove(wm);wm.geometry.dispose();waterMeshes.delete(k);}
    var dm=decorMeshes.get(k);
    if(dm){scene.remove(dm);dm.geometry.dispose();decorMeshes.delete(k);}
      removeLoadInd(cx2,cz2);
    }
    for(var j=0;j<newLoaded.length;j++){
      var cx3=newLoaded[j][0],cz3=newLoaded[j][1];
      dirtyChunks.add(ck(cx3,cz3));dirtyChunks.add(ck(cx3+1,cz3));
      dirtyChunks.add(ck(cx3-1,cz3));dirtyChunks.add(ck(cx3,cz3+1));
      dirtyChunks.add(ck(cx3,cz3-1));
    }
  }
  function markDirty(wx,wz){
    var cx=Math.floor(wx/CHUNK_SIZE),cz=Math.floor(wz/CHUNK_SIZE);
    var lx=wx-cx*CHUNK_SIZE,lz=wz-cz*CHUNK_SIZE;
    dirtyChunks.add(ck(cx,cz));
    if(lx===0)dirtyChunks.add(ck(cx-1,cz));
    if(lx===CHUNK_SIZE-1)dirtyChunks.add(ck(cx+1,cz));
    if(lz===0)dirtyChunks.add(ck(cx,cz-1));
    if(lz===CHUNK_SIZE-1)dirtyChunks.add(ck(cx,cz+1));
    if(lx===0&&lz===0)dirtyChunks.add(ck(cx-1,cz-1));
    if(lx===0&&lz===CHUNK_SIZE-1)dirtyChunks.add(ck(cx-1,cz+1));
    if(lx===CHUNK_SIZE-1&&lz===0)dirtyChunks.add(ck(cx+1,cz-1));
    if(lx===CHUNK_SIZE-1&&lz===CHUNK_SIZE-1)dirtyChunks.add(ck(cx+1,cz+1));
  }
  function processDirty(){
    if(dirtyChunks.size===0)return;
    var cnt=0,rem=[];
    dirtyChunks.forEach(function(key){
      if(cnt>=MAX_CHUNK_REBUILDS_PER_FRAME)return;
      if(!chunkData.has(key)){rem.push(key);return;}
      var parts=key.split(',');
      rebuildChunk(parseInt(parts[0],10),parseInt(parts[1],10));
      removeLoadInd(parseInt(parts[0],10),parseInt(parts[1],10));
      rem.push(key);cnt++;
    });
    for(var i=0;i<rem.length;i++)dirtyChunks.delete(rem[i]);
  }
  function clearAllChunks(){
    chunkData.clear();
  chunkMeshes.forEach(function(m){scene.remove(m);m.traverse(function(o){if(o.geometry)o.geometry.dispose();});});
  chunkMeshes.clear();
  waterMeshes.forEach(function(m){scene.remove(m);m.geometry.dispose();});
  waterMeshes.clear();
  decorMeshes.forEach(function(m){scene.remove(m);m.geometry.dispose();});
  decorMeshes.clear();dirtyChunks.clear();
    loadingIndicators.forEach(function(m){scene.remove(m);m.geometry.dispose();});
    loadingIndicators.clear();
    /* 也清理动物 */
    for(var i=0;i<animals.length;i++)scene.remove(animals[i].mesh);
    animals.length=0;
    lastPCX=null;lastPCZ=null;
  }
  var visTimer=0;
  function updateVisibility(dt){
    visTimer+=dt;
    if(visTimer<VISIBILITY_UPDATE_INTERVAL)return;
    visTimer=0;
    var px=player.pos.x,pz=player.pos.z;
    var maxD=LOAD_RADIUS*CHUNK_SIZE*CULL_DISTANCE_MUL;
    var maxSq=maxD*maxD;
    chunkMeshes.forEach(function(mesh,key){
      var parts=key.split(',');
      var cx=parseInt(parts[0],10)*CHUNK_SIZE+CHUNK_SIZE/2;
      var cz=parseInt(parts[1],10)*CHUNK_SIZE+CHUNK_SIZE/2;
      var dx=cx-px,dz=cz-pz;
      mesh.visible=(dx*dx+dz*dz)<maxSq;
    });
    waterMeshes.forEach(function(mesh,key){
      var parts=key.split(',');
      var cx=parseInt(parts[0],10)*CHUNK_SIZE+CHUNK_SIZE/2;
      var cz=parseInt(parts[1],10)*CHUNK_SIZE+CHUNK_SIZE/2;
      var dx=cx-px,dz=cz-pz;
      mesh.visible=(dx*dx+dz*dz)<maxSq;
    });
    decorMeshes.forEach(function(mesh,key){
      var parts=key.split(',');
      var cx=parseInt(parts[0],10)*CHUNK_SIZE+CHUNK_SIZE/2;
      var cz=parseInt(parts[1],10)*CHUNK_SIZE+CHUNK_SIZE/2;
      var dx=cx-px,dz=cz-pz;
      mesh.visible=(dx*dx+dz*dz)<maxSq;
    });
  }

  var highlightMesh=new THREE.Mesh(
    new THREE.BoxGeometry(1.004,1.004,1.004),
    new THREE.MeshBasicMaterial({color:0x000000,wireframe:true,transparent:true,opacity:0.45})
  );
  highlightMesh.visible=false;scene.add(highlightMesh);

  /* ═══ 方块破裂裂纹 ═══
     原版 destroy_stage_0~9，按 breakProgress 分 10 档贴到同一个立方体上。
     用 depthWrite:false + polygonOffset 避免和方块表面打架。 */
  var CRACK_IMG=[];
  for(var ci=0;ci<10;ci++){
    var cimg=new Image();
    /* ★ dataURL 优先，避免 file:// 下 canvas 污染（同上） */
    cimg.src=(window.MC_GUI_B64&&MC_GUI_B64['destroy_'+ci])||'../assets/mc-gui/destroy_'+ci+'.png';
    CRACK_IMG.push(cimg);
  }
  function crackTexture(i){
    var img=CRACK_IMG[i];
    if(!img||!img.complete||!img.naturalWidth)return null;
    if(!img._tex){
      var t=new THREE.Texture(img);
      t.magFilter=THREE.NearestFilter;t.minFilter=THREE.NearestFilter;
      t.generateMipmaps=false;t.needsUpdate=true;
      img._tex=t;
    }
    return img._tex;
  }
  /* 26.3 的 destroy_stage 是「白底 + 黑裂纹」，用 multiply 混合才会只留裂纹变暗 */
  var crackMat=new THREE.MeshBasicMaterial({
    transparent:true,opacity:1,depthWrite:false,
    blending:THREE.MultiplyBlending,
    polygonOffset:true,polygonOffsetFactor:-4,polygonOffsetUnits:-4
  });
  var crackMesh=new THREE.Mesh(new THREE.BoxGeometry(1.006,1.006,1.006),crackMat);
  crackMesh.visible=false;crackMesh.renderOrder=2;scene.add(crackMesh);
  var crackStage=-1;
  function setCrackStage(stage){
    if(stage===crackStage)return;
    crackStage=stage;
    crackMat.map=stage<0?null:crackTexture(stage);
    crackMat.needsUpdate=true;
  }

  /* ═══ 史蒂夫皮肤 ═══
     26.3 的 64×64 经典皮肤。UV 按官方模型布局：每 1 像素 = 1/16 格。
     BoxGeometry 的材质顺序是 [+x,-x,+y,-y,+z,-z]，对应皮肤 right/left/top/bottom/back/front。 */
  var STEVE_IMG=new Image();
  STEVE_IMG.src=(window.MC_ENT_B64&&MC_ENT_B64.steve)||'../assets/mc-entity/steve.png';
  var SKIN_UV={
    head:{right:[0,8,8,8],left:[16,8,8,8],top:[8,0,8,8],bottom:[16,0,8,8],front:[8,8,8,8],back:[24,8,8,8]},
    body:{right:[16,20,4,12],left:[28,20,4,12],top:[20,16,8,4],bottom:[28,16,8,4],front:[20,20,8,12],back:[32,20,8,12]},
    rArm:{right:[40,20,4,12],left:[48,20,4,12],top:[44,16,4,4],bottom:[48,16,4,4],front:[44,20,4,12],back:[52,20,4,12]},
    lArm:{right:[32,52,4,12],left:[40,52,4,12],top:[36,48,4,4],bottom:[40,48,4,4],front:[36,52,4,12],back:[44,52,4,12]},
    rLeg:{right:[0,20,4,12],left:[8,20,4,12],top:[4,16,4,4],bottom:[8,16,4,4],front:[4,20,4,12],back:[12,20,4,12]},
    lLeg:{right:[16,52,4,12],left:[24,52,4,12],top:[20,48,4,4],bottom:[24,48,4,4],front:[20,52,4,12],back:[28,52,4,12]}
  };
  var SKIN_FALLBACK={head:0xc79b6f,body:0x00a0a0,rArm:0xc79b6f,lArm:0xc79b6f,rLeg:0x3b3b8c,lLeg:0x3b3b8c};
  var skinMatQueue=[], skinTexCache={};
  function skinTex(rect){
    var key=rect.join(',');
    if(!skinTexCache[key])skinTexCache[key]=cropTex(STEVE_IMG,rect[0],rect[1],rect[2],rect[3]);
    return skinTexCache[key];
  }
  function skinMats(part,basic){
    var uv=SKIN_UV[part]||{};
    /* BoxGeometry 的材质顺序是 +X,-X,+Y,-Y,+Z,-Z；原版皮肤里 front 是 +Z、back 是 -Z。
       以前写成 [...,'back','front']，正反面是反的（第三人称时脸会出现在后脑勺）。 */
    var order=['right','left','top','bottom','front','back'], out=[];
    var ready=STEVE_IMG.complete&&STEVE_IMG.naturalWidth>0;
    for(var i=0;i<6;i++){
      var p=uv[order[i]];
      /* basic=true 用于第一人称手臂：原版手是「全亮」渲染，不跟着场景光照变暗 */
      var m=basic?new THREE.MeshBasicMaterial({color:SKIN_FALLBACK[part]||0xcccccc})
                 :new THREE.MeshLambertMaterial({color:SKIN_FALLBACK[part]||0xcccccc});
      if(p){
        if(ready){m.map=skinTex(p);m.color.setHex(0xffffff);}
        else{m.userData.skinRect=p;skinMatQueue.push(m);}
      }
      out.push(m);
    }
    return out;
  }
  STEVE_IMG.onload=function(){
    for(var i=0;i<skinMatQueue.length;i++){
      var m=skinMatQueue[i],r=m.userData.skinRect;
      if(!r)continue;
      m.map=skinTex(r);m.color.setHex(0xffffff);m.needsUpdate=true;
    }
    skinMatQueue.length=0;
    if(inventoryOpen)drawInvScreen();
  };

  /* ★ 第一人称右臂
     几何要点（照着原版看到的样子来，不是拍脑袋）：
       · 拳头在画面右下（约 74% 宽 / 85% 高），这是「手」的锚点，
         原版手持物也是挂在同一点附近（applyItemArmTransform 的 0.56/-0.52/-0.72）；
       · 前臂从拳头**朝右下角**退出去，肘/肩在屏幕外，
         所以空手时只看到前臂的皮肤，**看不到袖子**；
         以前方向写反了（朝右上），把肩膀和袖子一起拽进画面，
         看起来像一块带青色顶面的木板，非常奇怪；
       · 手臂本体就是 4×12×4 像素 = 0.25×0.75×0.25 格。 */
  var HAND_POS=new THREE.Vector3(0.294,-0.270,-0.80);
  var HAND_DIR=new THREE.Vector3(0.35,-0.94,0).normalize();  /* 拳头 → 肩膀：朝右下、与画面平行 */
  var ARM_LEN=0.75,ARM_W=0.25;
  var handPivot=new THREE.Group();
  handPivot.position.copy(HAND_POS);camera.add(handPivot);
  var handArm=new THREE.Mesh(new THREE.BoxGeometry(ARM_W,ARM_LEN,ARM_W),skinMats('rArm',true));
  handArm.position.copy(HAND_DIR).multiplyScalar(ARM_LEN/2);
  handArm.quaternion.setFromUnitVectors(new THREE.Vector3(0,1,0),HAND_DIR);
  handPivot.add(handArm);
  var handBasePos={x:HAND_POS.x,y:HAND_POS.y,z:HAND_POS.z};
  var handBaseRot={x:0,y:0,z:0};

  /* ═══ 第一人称手持物：选中方块→ 3D 小方块，物品→ 竖直贴片（原版样式） ═══ */
  var TILE_TEX_CACHE={};
  function tileTexture(tile){
    if(TILE_TEX_CACHE[tile])return TILE_TEX_CACHE[tile];
    var c=document.createElement('canvas');c.width=TILE_PX;c.height=TILE_PX;
    var g=c.getContext('2d');g.imageSmoothingEnabled=false;
    var col=tile%ATLAS_COLS,row=Math.floor(tile/ATLAS_COLS);
    g.drawImage(atlasCanvas,col*TILE_PX,row*TILE_PX,TILE_PX,TILE_PX,0,0,TILE_PX,TILE_PX);
    var t=new THREE.CanvasTexture(c);
    t.magFilter=THREE.NearestFilter;t.minFilter=THREE.NearestFilter;t.generateMipmaps=false;
    TILE_TEX_CACHE[tile]=t;
    return t;
  }
  var handHolder=new THREE.Group();
  /* 手持物挂在拳头外侧偏上、略朝镜头一点（原版手持物大约在 78% 宽 / 84% 高） */
  handHolder.position.set(0.00,0.04,-0.06);
  handPivot.add(handHolder);
  var handItemMesh=null;
  function updateHandItem(){
    /* 移除旧的 */
    while(handHolder.children.length)handHolder.remove(handHolder.children[0]);
    handItemMesh=null;
    var id=getSelectedItemId();
    var hasItem=false;
    if(id&&gameMode!=='spectator'){
      var def=BLOCKS[id];
      if(def){
        /* 方块：六个面用图集裁出的贴图 */
        hasItem=true;
        var mats=[def.side,def.side,def.top,def.bottom,def.side,def.side].map(function(t){
          /* 原版手持物也是全亮的，用 Basic 不受场景光照影响 */
          return new THREE.MeshBasicMaterial({map:tileTexture(t),transparent:true,alphaTest:0.05});
        });
        handItemMesh=new THREE.Mesh(new THREE.BoxGeometry(0.28,0.28,0.28),mats);
        handItemMesh.rotation.y=Math.PI/4+0.15;
        handItemMesh.rotation.x=0.10;
        handItemMesh.renderOrder=3;
        handHolder.add(handItemMesh);
      }else if(ITEMS[id]&&ITEMS[id].tile!=null){
        /* 物品：竖直平面，像原版拿剑/镐的卡片 */
        hasItem=true;
        var m=new THREE.MeshBasicMaterial({map:tileTexture(ITEMS[id].tile),transparent:true,alphaTest:0.05,side:THREE.DoubleSide});
        handItemMesh=new THREE.Mesh(new THREE.PlaneGeometry(0.34,0.34),m);
        handItemMesh.rotation.set(0.15,Math.PI/2-0.55,-0.25);
        handItemMesh.renderOrder=3;
        handHolder.add(handItemMesh);
      }
    }
    /* 拿着东西时藏起手臂（原版如此） */
    handArm.visible=!hasItem;
  }

  var player={
    pos:{x:0.5,y:SEA_LEVEL+2,z:0.5},vel:{x:0,y:0,z:0},
    onGround:false,health:20,maxHealth:20,fallStartY:null,regenTimer:0,
    hunger:20,maxHunger:20,saturation:5,exhaustion:0,
    hungerTimer:0,starveTimer:0,air:300,drownTimer:0,invuln:0,
    xp:{level:0,progress:0,total:0}
  };
  var yaw=0,pitch=0,walkPhase=0,swingTime=0,bobPhase=0;

  /* ★ 疾跑 + 挖掘状态 */
  var lastWTap=0, sprintLock=false;
  var breakProgress=0, breakTargetKey='', swingCd=0;

  function spawnPlayer(){
    var sx=0,sz=0,best=null;
    /* 调试世界：站在空地板上，正对东南方向的方块展区 */
    if(worldType==='debug'){
      var dsx=8,dsz=8;
      var dck=ck(Math.floor(dsx/CHUNK_SIZE),Math.floor(dsz/CHUNK_SIZE));
      if(!chunkData.has(dck))chunkData.set(dck,genChunk(Math.floor(dsx/CHUNK_SIZE),Math.floor(dsz/CHUNK_SIZE)));
      var dsy=1;
      for(var dy=WORLD_MAX_Y-1;dy>=WORLD_MIN_Y;dy--)if(isSolid(dsx,dy,dsz)){dsy=dy+1;break;}
      player.pos.x=dsx+0.5;player.pos.y=dsy+0.05;player.pos.z=dsz+0.5;
      player.vel.x=player.vel.y=player.vel.z=0;
      player.health=player.maxHealth;player.fallStartY=null;
      player.hunger=player.maxHunger;player.saturation=5;player.exhaustion=0;
      player.hungerTimer=0;player.starveTimer=0;
      yaw=(worldType==='debug')?Math.PI:-Math.PI*0.75;
      pitch=(worldType==='debug')?-0.20:-0.12;
      flying=false;sprintLock=false;
      return;
    }
    /* 出生点优先落在水面以上的陆地，别一睁眼就在海里 */
    for(var r=0;r<=256&&!best;r+=8){
      for(var a=0;a<16;a++){
        var ang=a/16*Math.PI*2;
        var tx=Math.round(Math.cos(ang)*r),tz=Math.round(Math.sin(ang)*r);
        var sp=tp(tx,tz);
        if(sp.height>=SEA_LEVEL+3&&sp.height<=SEA_LEVEL+34&&sp.biome!==BO&&sp.biome!==BC){best={x:tx,z:tz};break;}
      }
    }
    if(best){sx=best.x;sz=best.z;}
    var cx=Math.floor(sx/CHUNK_SIZE),cz=Math.floor(sz/CHUNK_SIZE);
    if(!chunkData.has(ck(cx,cz)))chunkData.set(ck(cx,cz),genChunk(cx,cz));
    var sy=WORLD_MAX_Y-1;
    for(var y=WORLD_MAX_Y-1;y>=WORLD_MIN_Y;y--)if(isSolid(sx,y,sz)){sy=y;break;}
    /* 万一还是在水下，浮到水面之上 */
    var topY=sy+1;
    while(topY<SEA_LEVEL+2&&getBlock(sx,topY,sz)===22)topY++;
    if(topY<=SEA_LEVEL)topY=SEA_LEVEL+1;
    player.pos.x=sx+0.5;player.pos.y=topY+0.05;player.pos.z=sz+0.5;
    player.vel.x=player.vel.y=player.vel.z=0;
    player.health=player.maxHealth;player.fallStartY=null;
    player.hunger=player.maxHunger;player.saturation=5;player.exhaustion=0;
    player.hungerTimer=0;player.starveTimer=0;
    yaw=0;pitch=-0.10;flying=false;sprintLock=false;
  }
  /* 取某格方块的碰撞箱（世界坐标），没有就返回 null */
  function blockAABBs(wx,wy,wz){
    var b=getBlock(wx,wy,wz);
    if(!hasCollision(b))return null;
    var s=shapeAt(b,wx,wy,wz);
    if(s.t==='full')return [[wx,wy,wz,wx+1,wy+1,wz+1]];
    var src=s.c||s.b,out=[];
    for(var i=0;i<src.length;i++){
      var q=src[i];
      out.push([wx+q[0],wy+q[1],wz+q[2],wx+q[3],wy+q[4],wz+q[5]]);
    }
    return out;
  }
  var _tmpBoxes=[];
  /* ★ 自动上台阶：脚前有 ≤0.6 格高的矮台阶（半砖/楼梯/地毯）就直接贴上去。
     原版没有「跳」这个动作，autoJump 那套只负责 1 格高的整块墙。 */
  function stepUp(mvx,mvz){
    if(!player.onGround)return false;
    var sp=Math.hypot(mvx,mvz);
    if(sp<0.05)return false;
    var p=player.pos;
    var fx=Math.floor(p.x+mvx/sp*0.45),fz=Math.floor(p.z+mvz/sp*0.45);
    var fy=Math.floor(p.y+0.0001);
    var boxes=blockAABBs(fx,fy,fz);
    if(!boxes)return false;
    var top=-1e9;
    for(var i=0;i<boxes.length;i++)if(boxes[i][4]>top)top=boxes[i][4];
    var dh=top-p.y;
    if(dh<=0.001||dh>0.6)return false;
    var ny=p.y+dh+0.0002;
    /* 抬上去之后头顶不能撞到东西 */
    var y0=Math.floor(ny),y1=Math.floor(ny+PLAYER_HEIGHT-0.001);
    var x0=Math.floor(p.x-PLAYER_HALF),x1=Math.floor(p.x+PLAYER_HALF);
    var z0=Math.floor(p.z-PLAYER_HALF),z1=Math.floor(p.z+PLAYER_HALF);
    for(var x=x0;x<=x1;x++)for(var y=y0;y<=y1;y++)for(var z=z0;z<=z1;z++){
      var bs=blockAABBs(x,y,z);
      if(!bs)continue;
      for(var j=0;j<bs.length;j++){
        var bb=bs[j];
        if(bb[4]<=ny+0.001)continue;
        if(bb[0]<p.x+PLAYER_HALF&&bb[3]>p.x-PLAYER_HALF&&
           bb[2]<p.z+PLAYER_HALF&&bb[5]>p.z-PLAYER_HALF&&
           bb[1]<ny+PLAYER_HEIGHT-0.001)return false;
      }
    }
    p.y=ny;player.vel.y=0;player.onGround=true;
    return true;
  }
  function collide(axis,delta){
    if(delta===0)return;
    var p=player.pos;p[axis]+=delta;
    var minX=Math.floor(p.x-PLAYER_HALF)-1,maxX=Math.floor(p.x+PLAYER_HALF)+1;
    var minY=Math.floor(p.y)-1,maxY=Math.floor(p.y+PLAYER_HEIGHT)+1;
    var minZ=Math.floor(p.z-PLAYER_HALF)-1,maxZ=Math.floor(p.z+PLAYER_HALF)+1;
    var px0=p.x-PLAYER_HALF,px1=p.x+PLAYER_HALF;
    var py0=p.y,py1=p.y+PLAYER_HEIGHT;
    var pz0=p.z-PLAYER_HALF,pz1=p.z+PLAYER_HALF;
    var best=null;
    for(var x=minX;x<=maxX;x++)for(var y=minY;y<=maxY;y++)for(var z=minZ;z<=maxZ;z++){
      var boxes=blockAABBs(x,y,z);
      if(!boxes)continue;
      for(var bi=0;bi<boxes.length;bi++){
        var q=boxes[bi];
        if(px1<=q[0]||px0>=q[3]||py1<=q[1]||py0>=q[4]||pz1<=q[2]||pz0>=q[5])continue;
        if(axis==='x'){
          if(delta>0){if(best===null||q[0]<best)best=q[0];}
          else{if(best===null||q[3]>best)best=q[3];}
        }else if(axis==='z'){
          if(delta>0){if(best===null||q[2]<best)best=q[2];}
          else{if(best===null||q[5]>best)best=q[5];}
        }else{
          if(delta>0){if(best===null||q[1]<best)best=q[1];}
          else{if(best===null||q[4]>best)best=q[4];}
        }
      }
    }
    if(best===null)return;
    if(axis==='x'){
      p.x=delta>0?best-PLAYER_HALF-0.0001:best+PLAYER_HALF+0.0001;
      player.vel.x=0;
    }else if(axis==='z'){
      p.z=delta>0?best-PLAYER_HALF-0.0001:best+PLAYER_HALF+0.0001;
      player.vel.z=0;
    }else if(delta>0){
      p.y=best-PLAYER_HEIGHT-0.0001;player.vel.y=0;
    }else{
      p.y=best+0.0001;player.vel.y=0;player.onGround=true;
    }
  }

  var keys={},mouseHeld=[false,false,false];
  var breakTimer=0,placeTimer=0;

  window.addEventListener('keydown',function(e){
    if(mapOpen){
      if(e.key==='Escape'||e.key.toLowerCase()==='m'){closeMap();e.preventDefault();}
      return;
    }
    if(chatOpen){
      if(e.key==='Escape'){closeChat();e.preventDefault();}
      else if(e.key==='Enter'){sendChat();e.preventDefault();}
      return;
    }
    var k=e.key.toLowerCase();
    /* F3：原版调试层开关（坐标/群系/模式/FPS） */
    if(e.key==='F3'||e.code==='F3'){
      if(appState==='playing'||appState==='paused'){
        debugHudOn=!debugHudOn;
        $('hudTop').classList.toggle('show',debugHudOn);
      }
      e.preventDefault();return;
    }
    var wasDown=keys[k]||false;
    keys[k]=true;
    if(e.code==='Space')keys[' ']=true;
    if(['arrowup','arrowdown','arrowleft','arrowright',' '].indexOf(k)>=0)e.preventDefault();
    /* ★ 双击 W 检测疾跑 */
    if(k==='w'&&!wasDown){
      var nowT=performance.now();
      if(nowT-lastWTap<300)sprintLock=true;
      lastWTap=nowT;
    }
    /* 原版行为：选项界面按 ESC 回上一层，死亡界面按 ESC 无效 */
    if(e.key==='Escape'){
      if(appState==='settings'){closeSettings();e.preventDefault();return;}
      if(appState==='dead'){e.preventDefault();return;}
    }
    if(appState!=='playing')return;
    if(k==='t'&&!inventoryOpen){openChat(false);e.preventDefault();return;}
    if(k==='/'&&!inventoryOpen){openChat(true);e.preventDefault();return;}
    if(k==='e'&&gameMode!=='spectator'){toggleInv();return;}
    if(e.key==='Escape'&&inventoryOpen){closeInv();e.preventDefault();return;}
    if(k==='q'){
      if(inventoryOpen){
        if(cursorItem){addChat('丢弃：'+itemName(cursorItem.id)+' x'+cursorItem.count,'system');cursorItem=null;refreshInvUI();}
        return;
      }
      if(gameMode!=='creative'&&gameMode!=='spectator'){
        var it=hotbarSlots[selectedSlot];
        if(it){addChat('丢弃：'+itemName(it.id)+' x'+it.count,'system');hotbarSlots[selectedSlot]=null;updHotSlot(hotbarEl.children[selectedSlot],null);}
      }
      return;
    }
    if(k==='m'&&!inventoryOpen){
      var ms=['creative','survival','adventure','spectator'];
      setGameMode(ms[(ms.indexOf(gameMode)+1)%ms.length]);return;
    }
    if(e.code==='Space'&&!inventoryOpen&&gameMode==='creative'){
      var now=performance.now();
      if(now-lastSpaceTap<280){flying=!flying;player.vel.y=0;toast(flying?'✦ 飞行模式：开启':'✦ 飞行模式：关闭');lastSpaceTap=0;}
      else lastSpaceTap=now;
    }
    var n=parseInt(k,10);
    if(!isNaN(n)&&n>=1&&n<=9&&!inventoryOpen)selectSlot(n-1);
  });
  window.addEventListener('keyup',function(e){
    var k=e.key.toLowerCase();
    keys[k]=false;
    if(e.code==='Space')keys[' ']=false;
    if(k==='w')sprintLock=false;
  });
  window.addEventListener('blur',function(){for(var k in keys)keys[k]=false;mouseHeld[0]=mouseHeld[2]=false;sprintLock=false;});
  renderer.domElement.addEventListener('contextmenu',function(e){e.preventDefault();});
  renderer.domElement.addEventListener('mousedown',function(e){
    if(appState!=='playing'||inventoryOpen||chatOpen)return;
    /* ★ 指针没锁时第一下点击只用来上锁，不触发挖掘/放置 */
    if(!pointerLocked&&!isTouchUI){lockPointer();return;}
    e.preventDefault();
    if(e.button===0){
      mouseHeld[0]=true;
      breakProgress=0;breakTargetKey='';
      breakTimer=0;
      /* ★ 准星对着动物时，左键是攻击而不是挖掘 */
      if(tryAttackAnimal())return;
      if(gameMode==='creative')updateBreaking(0);
    }
    if(e.button===2){
      mouseHeld[2]=true;
      /* ★ 修复双放：mousedown 立刻放置后，把计时器设满，避免 updateActions 立即又触发 */
      placeTimer=PLACE_COOLDOWN;
      doPlace();
    }
  });
  window.addEventListener('mouseup',function(e){
    if(e.button===0){mouseHeld[0]=false;breakProgress=0;breakTargetKey='';}
    if(e.button===2)mouseHeld[2]=false;
  });
  window.addEventListener('mousemove',function(e){
    if(!pointerLocked||appState!=='playing'||inventoryOpen||chatOpen)return;
    var sens=settings.sensitivity*0.001;
    yaw-=e.movementX*sens;
    var inv=settings.invertMouse?-1:1;
    pitch-=e.movementY*sens*inv;
    var lim=Math.PI/2-0.01;
    if(pitch>lim)pitch=lim;if(pitch<-lim)pitch=-lim;
  });
  window.addEventListener('wheel',function(e){
    if(appState!=='playing'||inventoryOpen||chatOpen)return;
    if(gameMode==='spectator')return;
    var dir=e.deltaY>0?1:-1;
    selectSlot(((selectedSlot+dir)%9+9)%9);
  },{passive:true});
  /* ★ 统一的指针锁定入口。
     Chrome 在 ESC 解锁后约 1.25s 内再次请求会直接 reject（还会抛
     WrongDocumentError / SecurityError），之前直接调用没接住，
     表现就是「鼠标总是冒出来、点不动视角」。这里失败自动重试。 */
  var lockRetryTimer=null;
  function lockPointer(){
    if(isTouchUI||!hasFine)return;
    if(!renderer||!renderer.domElement)return;
    var el=renderer.domElement;
    if(document.pointerLockElement===el)return;
    if(lockRetryTimer){clearTimeout(lockRetryTimer);lockRetryTimer=null;}
    var tries=0;
    function attempt(){
      lockRetryTimer=null;
      if(appState!=='playing'||inventoryOpen||chatOpen||mapOpen)return;
      if(document.pointerLockElement===el)return;
      var p=null;
      try{p=el.requestPointerLock();}catch(e){p=null;}
      if(p&&p.catch){
        p.catch(function(){
          if(++tries<=3&&!lockRetryTimer)lockRetryTimer=setTimeout(attempt,450);
        });
      }else if(!p&&tries<3){
        /* 老浏览器同步失败：也重试 */
        tries++;lockRetryTimer=setTimeout(attempt,450);
      }
    }
    attempt();
  }
  document.addEventListener('pointerlockchange',function(){
    pointerLocked=(document.pointerLockElement===renderer.domElement);
    if(!pointerLocked&&appState==='playing'&&!inventoryOpen&&!chatOpen&&hasFine)setAppState('paused');
  });

  var moveTouchId=null,lookTouchId=null,lookTouchPos=null;
  var touchMoveX=0,touchMoveY=0;
  var joyEl=$('moveJoystick'),stickEl=$('moveStick');
  var joyCX=0,joyCY=0,joyR=50;
  function updateJoy(cx,cy){
    var dx=cx-joyCX,dy=cy-joyCY,d=Math.hypot(dx,dy);
    if(d>joyR){dx=dx/d*joyR;dy=dy/d*joyR;}
    stickEl.style.transform='translate(calc(-50% + '+dx+'px), calc(-50% + '+dy+'px))';
    touchMoveX=dx/joyR;touchMoveY=dy/joyR;
  }
  if(supportsTouch){
    joyEl.addEventListener('touchstart',function(e){
      if(appState!=='playing'||inventoryOpen)return;
      e.preventDefault();
      var t=e.changedTouches[0],r=joyEl.getBoundingClientRect();
      joyCX=r.left+r.width/2;joyCY=r.top+r.height/2;
      moveTouchId=t.identifier;updateJoy(t.clientX,t.clientY);
    },{passive:false});
    joyEl.addEventListener('touchmove',function(e){
      e.preventDefault();
      for(var i=0;i<e.changedTouches.length;i++)
        if(e.changedTouches[i].identifier===moveTouchId)updateJoy(e.changedTouches[i].clientX,e.changedTouches[i].clientY);
    },{passive:false});
    joyEl.addEventListener('touchend',function(e){
      for(var i=0;i<e.changedTouches.length;i++)
        if(e.changedTouches[i].identifier===moveTouchId){
          moveTouchId=null;touchMoveX=0;touchMoveY=0;
          stickEl.style.transform='translate(-50%,-50%)';
        }
    });
    var lookArea=$('mobileLookArea');
    lookArea.addEventListener('touchstart',function(e){
      if(appState!=='playing'||inventoryOpen||lookTouchId!==null)return;
      var t=e.changedTouches[0];
      lookTouchId=t.identifier;lookTouchPos={x:t.clientX,y:t.clientY};
    },{passive:false});
    lookArea.addEventListener('touchmove',function(e){
      if(lookTouchId===null)return;
      for(var i=0;i<e.changedTouches.length;i++){
        var t=e.changedTouches[i];
        if(t.identifier===lookTouchId){
          var dx=t.clientX-lookTouchPos.x,dy=t.clientY-lookTouchPos.y;
          lookTouchPos.x=t.clientX;lookTouchPos.y=t.clientY;
          var sens=settings.sensitivity*0.0025;
          yaw-=dx*sens;pitch-=dy*sens;
          var lim=Math.PI/2-0.01;
          if(pitch>lim)pitch=lim;if(pitch<-lim)pitch=-lim;
        }
      }
      e.preventDefault();
    },{passive:false});
    lookArea.addEventListener('touchend',function(e){
      if(lookTouchId===null)return;
      for(var i=0;i<e.changedTouches.length;i++)
        if(e.changedTouches[i].identifier===lookTouchId)lookTouchId=null;
    });
    function bindHold(id,cb,stop){
      var el=$(id);if(!el)return;
      el.addEventListener('touchstart',function(e){
        if(appState!=='playing'||inventoryOpen)return;e.preventDefault();if(cb)cb();
      },{passive:false});
      el.addEventListener('touchend',function(e){e.preventDefault();if(stop)stop();},{passive:false});
      el.addEventListener('touchcancel',function(e){e.preventDefault();if(stop)stop();},{passive:false});
    }
    bindHold('mBreakBtn',function(){mouseHeld[0]=true;breakTimer=0;breakProgress=0;breakTargetKey='';},function(){mouseHeld[0]=false;breakProgress=0;});
    bindHold('mPlaceBtn',function(){mouseHeld[2]=true;placeTimer=PLACE_COOLDOWN;doPlace();},function(){mouseHeld[2]=false;});
    bindHold('mJumpBtn',function(){
      keys[' ']=true;
      var now=performance.now();
      if(gameMode==='creative'){
        if(now-lastSpaceTap<400){flying=!flying;player.vel.y=0;toast(flying?'✦ 飞行模式：开启':'✦ 飞行模式：关闭');lastSpaceTap=0;}
        else lastSpaceTap=now;
      }
    },function(){keys[' ']=false;});
    $('mFlyBtn').addEventListener('click',function(e){e.preventDefault();if(gameMode!=='creative'){toast('仅创造模式可飞行');return;}flying=!flying;player.vel.y=0;toast(flying?'✦ 飞行模式：开启':'✦ 飞行模式：关闭');});
    $('mInvBtn').addEventListener('click',function(e){e.preventDefault();if(gameMode!=='spectator')toggleInv();});
    $('mChatBtn').addEventListener('click',function(e){e.preventDefault();if(appState==='playing')openChat(false);});
    $('mMenuBtn').addEventListener('click',function(e){e.preventDefault();if(appState==='playing')setAppState('paused');else if(appState==='paused')setAppState('playing');});
  }

  var screens={
    mainMenu:$('mainMenuScreen'),multiplayer:$('multiplayerScreen'),
    createRoom:$('createRoomScreen'),worldSelect:$('worldSelectScreen'),
    createWorld:$('createWorldScreen'),settings:$('settingsScreen'),pause:$('pauseScreen'),guide:$('guideScreen')
  };
  var debugHudOn=false,tipsTimer=null,tipsDone=false;
  /* 操作提示只在进世界后显示 15 秒，之后淡出——原版 HUD 上不该常驻这一块 */
  function startTipsTimer(){
    if(tipsDone||tipsTimer)return;
    tipsTimer=setTimeout(function(){
      tipsTimer=null;tipsDone=true;
      var t=$('tips');if(!t)return;
      t.classList.add('fade');
      setTimeout(function(){if(tipsDone)t.style.display='none';},900);
    },15000);
  }
  var deathScreen=$('deathScreen'),inventoryScreen=$('inventoryScreen');
  var bgDecorEl=$('bgDecor'),chatBoxEl=$('chatBox'),chatInputEl=$('chatInput');
  var chunkLoadingEl=$('chunkLoading'),loadingScreenEl=$('loadingScreen');
  var mobileControls=$('mobileControls');

  /* ══════════════════════════════════════════════════════════════════
     ★ 原版 GUI 缩放 + 界面排版
     原版 guiScale：取最大的 s 使 ceil(w/s)≥320 且 ceil(h/s)≥240，
     界面按 guiWidth×guiHeight 这块「GUI 像素」画布来布局，再整体放大 s 倍。
     我们照做：GUI_W/GUI_H 就是这块画布，层上用 zoom 放大。
     ══════════════════════════════════════════════════════════════════ */
  var GUI_S=1,GUI_W=320,GUI_H=240;
  function calcGuiScale(){
    var want=settings.guiScale|0;
    var s=want>0?want:8;
    while(s>1&&(window.innerWidth/s<320||window.innerHeight/s<240))s--;
    return Math.max(1,Math.min(8,s));
  }
  function layoutGuiLayer(){
    var l=$('guiLayer');if(!l)return;
    GUI_S=calcGuiScale();
    GUI_W=Math.ceil(window.innerWidth/GUI_S);
    GUI_H=Math.ceil(window.innerHeight/GUI_S);
    l.style.zoom=GUI_S;
    l.style.width=GUI_W+'px';
    l.style.height=GUI_H+'px';
    layoutVanillaScreens();
  }
  function layoutVanillaScreens(){
    var W=GUI_W,H=GUI_H;
    /* —— 标题界面：原版 logo 左边界 = W/2-128，宽 256×64；
       按钮列从 H/4+48 起，每行 24 像素（20 高 + 4 间距）—— */
    var logo=$('titleLogo');
    if(logo){
      var logoTop=Math.round(H/4-40);
      logo.style.left=Math.round(W/2-128)+'px';
      logo.style.top=logoTop+'px';
      /* 「JAVA EDITION」贴在 logo 正下方，跟原版一样紧挨着 */
      var ed=$('titleEdition');
      if(ed){ed.style.left=Math.round(W/2-64)+'px';ed.style.top=(logoTop+64)+'px';}
      /* 闪标语在 logo 右下角，倾斜 20° 压在上面 */
      var sp=$('titleSplash');
      if(sp){
        sp.style.left=Math.round(W/2+78)+'px';
        sp.style.top=(logoTop+46)+'px';
        sp.style.transform='rotate(-20deg)';
      }
      var col=$('titleBtnCol');
      if(col){
        col.style.left=Math.round(W/2-100)+'px';
        col.style.top=Math.round(H/4+48)+'px';
      }
      var ic=$('titleIconRow');
      if(ic){
        ic.style.left=Math.round(W/2+104)+'px';
        ic.style.top=Math.round(H/4+48+72)+'px';
      }
    }
    /* —— 死亡界面：标题 y=30（原版 2 倍字号），按钮 H/4+72 与 H/4+120 —— */
    var dt=$('deathTitle');
    if(dt)dt.style.top='30px';
    var rb=$('respawnBtn');if(rb)rb.style.top=Math.round(H/4+72)+'px';
    var db=$('deathTitleBtn');if(db)db.style.top=Math.round(H/4+120)+'px';
  }
  /* 滑条：原版 AbstractSliderButton —— 轨道 200×20，把手 8×20 在 (w-8)*value 处 */
  function vSlider(opts){
    var el=document.createElement('div');
    el.className='vslider';
    if(opts.width)el.style.width=opts.width+'px';
    var knob=document.createElement('div');knob.className='knob';
    var lab=document.createElement('div');lab.className='lab';
    var span=document.createElement('span');span.className='vt';
    lab.appendChild(span);el.appendChild(knob);el.appendChild(lab);
    var dragging=false;
    function pct(){
      var v=(settings[opts.key]-opts.min)/(opts.max-opts.min);
      return Math.max(0,Math.min(1,v));
    }
    function paint(){
      var w=el.offsetWidth||200;
      knob.style.left=Math.round(pct()*(w-8))+'px';
      span.textContent=opts.label+'：'+(opts.fmt?opts.fmt(settings[opts.key]):settings[opts.key]);
    }
    function apply(clientX){
      var r=el.getBoundingClientRect();
      var k=Math.max(0,Math.min(1,(clientX-r.left)/r.width));
      var raw=opts.min+k*(opts.max-opts.min);
      var v=Math.round(raw/opts.step)*opts.step;
      v=Math.max(opts.min,Math.min(opts.max,v));
      v=Math.round(v*1000)/1000;
      settings[opts.key]=v;
      paint();
      if(opts.onChange)opts.onChange(v);
      saveSettings();
    }
    el.addEventListener('pointerdown',function(e){
      dragging=true;el.setPointerCapture(e.pointerId);apply(e.clientX);e.preventDefault();
    });
    el.addEventListener('pointermove',function(e){if(dragging)apply(e.clientX);});
    el.addEventListener('pointerup',function(e){dragging=false;try{el.releasePointerCapture(e.pointerId);}catch(_){}});
    el.addEventListener('pointercancel',function(){dragging=false;});
    el._paint=paint;
    setTimeout(paint,0);
    return el;
  }
  /* 循环按钮：原版 CycleButton —— 点一下切到下一个值，文字是「标签：值」 */
  function vCycle(opts){
    var b=document.createElement('button');
    b.className='vbtn'+(opts.cls?' '+opts.cls:'');
    function idx(){
      for(var i=0;i<opts.values.length;i++)if(opts.values[i]===settings[opts.key])return i;
      return 0;
    }
    function paint(){
      var v=opts.values[idx()];
      b.textContent=opts.label+'：'+(opts.fmt?opts.fmt(v):v);
    }
    b.addEventListener('click',function(){
      var i=(idx()+1)%opts.values.length;
      settings[opts.key]=opts.values[i];
      paint();
      if(opts.onChange)opts.onChange(opts.values[i]);
      saveSettings();
    });
    b._paint=paint;
    paint();
    return b;
  }

  function setAppState(s){
    appState=s;
    for(var k in screens)screens[k].classList.add('hidden');
    if(s==='mainMenu')screens.mainMenu.classList.remove('hidden');
    if(s==='multiplayer')screens.multiplayer.classList.remove('hidden');
    if(s==='createRoom')screens.createRoom.classList.remove('hidden');
    if(s==='worldSelect')screens.worldSelect.classList.remove('hidden');
    if(s==='createWorld')screens.createWorld.classList.remove('hidden');
    if(s==='guide')screens.guide.classList.remove('hidden');
    if(s==='settings')screens.settings.classList.remove('hidden');
    if(s==='paused')screens.pause.classList.remove('hidden');
    /* 主菜单全景只在自己当背景时显示（进世界就藏起来，省一次合成） */
    var tb=$('titleBg');
    if(tb)tb.classList.toggle('hidden',s!=='mainMenu');
    var gb=$('guiBlur');
    if(gb)gb.style.display=(s==='paused'||s==='settings')?'block':'none';
    /* 区块加载提示只在真正游戏时出现，否则会顶在暂停标题上 */
    if(s!=='playing')$('chunkLoading').style.display='none';
    if(s==='settings'){refreshSettings();}
    layoutGuiLayer();
    var inGame=(s==='playing'||s==='paused'||s==='dead');
    bgDecorEl.classList.toggle('hidden',inGame);
    /* 坐标/群系/FPS 是原版 F3 的内容：默认不显示，按 F3 切 */
    $('hudTop').classList.toggle('show',inGame&&debugHudOn);
    $('tips').style.display=(s==='playing'&&!isTouchUI&&!tipsDone)?'block':'none';
    if(inGame&&!isTouchUI&&!tipsDone)startTipsTimer();
    $('crosshair').style.display=(s==='playing'&&gameMode!=='spectator'&&!inventoryOpen&&!chatOpen)?'block':'none';
    $('hotbar').style.display=(inGame&&gameMode!=='spectator')?'flex':'none';
    $('xpBar').style.display=(inGame&&gameMode!=='spectator')?'block':'none';
    $('healthBar').style.display=(inGame&&(gameMode==='survival'||gameMode==='hardcore'))?'block':'none';
    $('hungerBar').style.display=(inGame&&(gameMode==='survival'||gameMode==='hardcore'))?'block':'none';
    drawArmorBar();
    chatBoxEl.classList.toggle('visible',inGame);
    $('playerList').style.display=(inGame&&isMultiplayer)?'flex':'none';
    mobileControls.classList.toggle('show',s==='playing'&&isTouchUI&&!inventoryOpen);
    if(s==='playing'){
      if(!inventoryOpen&&!chatOpen)lockPointer();
    }else{
      if(document.pointerLockElement)document.exitPointerLock();
    }
  }
  function setGameMode(mode){
    var prev=gameMode;gameMode=mode;
    var names={creative:'创造',survival:'生存',spectator:'旁观',adventure:'冒险'};
    $('hudMode').textContent='模式：'+names[mode];
    if(mode!=='creative'&&mode!=='spectator')flying=false;
    if(mode==='spectator')flying=true;
    player.vel.y=0;player.fallStartY=null;
    if(prev!==mode&&appState==='playing')toast('✦ 已切换至'+names[mode]+'模式');
    if(appState==='playing'||appState==='paused'||appState==='dead'){
      $('crosshair').style.display=(mode!=='spectator'&&!inventoryOpen&&!chatOpen)?'block':'none';
      $('hotbar').style.display=(mode!=='spectator')?'flex':'none';
      $('xpBar').style.display=(mode!=='spectator')?'block':'none';
      $('healthBar').style.display=(mode==='survival'||mode==='hardcore')?'block':'none';
      $('hungerBar').style.display=(mode==='survival'||mode==='hardcore')?'block':'none';
      drawArmorBar();
      $('hudTop').classList.toggle('show',debugHudOn);
    }
  }
  function showLoad(){loadingScreenEl.classList.remove('hidden');$('loadingBar').style.width='0%';$('loadingStatus').textContent='正在准备...';}
  function setLoadProgress(c,t,s){$('loadingBar').style.width=(t>0?(c/t)*100:0)+'%';$('loadingStatus').textContent=s||('正在生成区块... '+c+' / '+t);}
  function hideLoad(){loadingScreenEl.classList.add('hidden');}
  function addChat(text,type){
    var el=document.createElement('div');
    el.className='chat-msg '+(type||'');el.innerHTML=text;
    chatBoxEl.appendChild(el);
    while(chatBoxEl.children.length>10)chatBoxEl.removeChild(chatBoxEl.firstChild);
    setTimeout(function(){
      if(el.parentNode){el.style.transition='opacity .5s';el.style.opacity='0';
        setTimeout(function(){if(el.parentNode)el.parentNode.removeChild(el);},500);}
    },20000);
  }
  function openChat(isCmd){
    if(appState!=='playing')return;
    chatOpen=true;chatInputEl.classList.add('visible');
    var f=$('chatInputField');f.value=isCmd?'/':'';
    $('chatPrefix').textContent=isCmd?'/':'>';
    if(document.pointerLockElement)document.exitPointerLock();
    setTimeout(function(){f.focus();},10);
  }
  function closeChat(){
    chatOpen=false;chatInputEl.classList.remove('visible');
    $('chatInputField').value='';
    if(appState==='playing'&&!inventoryOpen)lockPointer();
  }
  function sendChat(){
    var f=$('chatInputField'),text=f.value.trim();
    if(text===''){closeChat();return;}
    if(text.charAt(0)==='/')execCmd(text.slice(1));
    else{
      addChat('<span class="sender">'+escHtml(myPlayerName)+'</span> '+escHtml(text),'player');
      if(isMultiplayer&&net.connected)net.sendChat(text);
    }
    f.value='';closeChat();
  }
  function escHtml(s){return String(s).replace(/[&<>"']/g,function(c){return{'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c];});}
  function execCmd(cmdStr){
    var parts=cmdStr.trim().split(/\s+/),cmd=parts[0].toLowerCase(),args=parts.slice(1);
    switch(cmd){
      case 'help':addChat('指令：/help /seed /gamemode /time /tp /kill /spawn /list /clear /give /save /spawnanimals','system');break;
      case 'seed':addChat('世界种子：'+WORLD_SEED,'success');break;
      case 'save':saveWorldNow(true);break;
      case 'spawnanimals':for(var z=0;z<8;z++)spawnAnimalNearPlayer();addChat('已生成 8 只动物','success');break;
      case 'time':{
        var tv=(args[0]||'').toLowerCase();
        if(tv==='set')tv=(args[1]||'').toLowerCase();
        if(tv==='day'||tv==='noon')worldTime=0.5;
        else if(tv==='night'||tv==='midnight')worldTime=0.0;
        else if(tv==='sunset'||tv==='dusk')worldTime=0.75;
        else if(tv==='sunrise'||tv==='dawn')worldTime=0.25;
        else{addChat('用法：/time set day|noon|sunset|night','error');break;}
        addChat('时间已设为 '+tv,'success');
        break;
      }
      case 'gamemode':case 'gm':{
        var mode=(args[0]||'').toLowerCase();
        var mm={'0':'survival','1':'creative','2':'adventure','3':'spectator','s':'survival','c':'creative','a':'adventure','sp':'spectator'};
        mode=mm[mode]||mode;
        if(['creative','survival','adventure','spectator'].indexOf(mode)>=0){setGameMode(mode);addChat('已切换 '+mode,'success');}
        else addChat('用法：/gamemode <模式>','error');break;
      }
      case 'give':{
        var id=parseInt(args[0],10),cnt=parseInt(args[1],10)||1;
        if(BLOCKS[id]||ITEMS[id]){addItem(id,cnt);addChat('已获得 '+itemName(id)+' x'+cnt,'success');}
        else addChat('未知方块 ID','error');
        break;
      }
      case 'tp':
        if(args.length===3){
          var tx=parseFloat(args[0]),ty=parseFloat(args[1]),tz=parseFloat(args[2]);
          if(!isNaN(tx)&&!isNaN(ty)&&!isNaN(tz)){player.pos.x=tx+0.5;player.pos.y=ty;player.pos.z=tz+0.5;player.vel.y=0;addChat('已传送','success');}
          else addChat('坐标必须是数字','error');
        }else addChat('用法：/tp <x> <y> <z>','error');break;
      case 'clear':
        if(args[0]==='chat')chatBoxEl.innerHTML='';
        else{
          for(var i=0;i<9;i++)hotbarSlots[i]=null;
          for(var j=0;j<BACKPACK_SIZE;j++)backpackSlots[j]=null;
          updateHotbarDisplay();
          if(inventoryOpen)refreshInvUI();
          addChat('已清空背包','system');
        }
        break;
      case 'kill':applyDamage(20);addChat('已自杀','system');break;
      case 'spawn':spawnPlayer();updateChunks(true);addChat('已回出生点','success');break;
      case 'list':
        if(isMultiplayer){
          var names=[myPlayerName+' (你)'];
          net.remotePlayers.forEach(function(p){names.push(p.name);});
          addChat('在线 ('+names.length+'/'+(currentRoom?currentRoom.max_players:1)+')：'+names.join(', '),'system');
        }else addChat('在线 (1/1)：'+myPlayerName,'system');break;
      default:addChat('未知指令：/'+cmd,'error');
    }
  }

  $('singlePlayerBtn').addEventListener('click',function(){refreshWorlds();setAppState('worldSelect');});
  $('multiPlayerBtn').addEventListener('click',function(){refreshRooms();setAppState('multiplayer');});
  if($('optionsBtn2'))$('optionsBtn2').addEventListener('click',function(){prevScreen='mainMenu';setAppState('settings');});
  if($('menuLangBtn'))$('menuLangBtn').addEventListener('click',function(){toast('暂时只有简体中文');});
  if($('menuAccessBtn'))$('menuAccessBtn').addEventListener('click',function(){toast('无障碍选项还没做');});
  if($('realmsBtn'))$('realmsBtn').addEventListener('click',function(){toast('Realms 需要正版账号，这里用「多人游戏」代替');});
  $('quitGameBtn').addEventListener('click',function(){if(confirm('确定要退出游戏吗？')){window.close();setTimeout(function(){setAppState('mainMenu');},100);}});
  $('guideBtn').addEventListener('click',function(){setAppState('guide');});
  $('guideBackBtn').addEventListener('click',function(){setAppState('mainMenu');});
  $('guideDoneBtn').addEventListener('click',function(){setAppState('mainMenu');});
  $('menuAccessBtn').addEventListener('click',function(){prevScreen='mainMenu';setAppState('settings');});
  $('quitGameBtn').removeEventListener('click',function(){});
  $('quitGameBtn').onclick=function(){window.location.href='../index.html';};
  $('respawnBtn').addEventListener('click',respawnNow);
  $('deathTitleBtn').addEventListener('click',function(){
    deathScreen.classList.add('hidden');
    captureWorld();clearAllChunks();currentWorld=null;refreshWorlds();setAppState('mainMenu');
  });

  function fmtDate(ts){if(!ts)return '从未';var d=Date.now()-ts;
    if(d<60000)return '刚刚';if(d<3600000)return Math.floor(d/60000)+' 分钟前';
    if(d<86400000)return Math.floor(d/3600000)+' 小时前';
    var t=new Date(ts);return t.getFullYear()+'-'+String(t.getMonth()+1).padStart(2,'0')+'-'+String(t.getDate()).padStart(2,'0');}
  function modeLabel(m){return{survival:'生存',creative:'创造',hardcore:'极限',adventure:'冒险'}[m]||'生存';}
  function typeLabel(t){return{default:'默认',flat:'超平坦',largeBiomes:'大型群系',amplified:'放大化',debug:'调试世界'}[t]||'默认';}

  function refreshWorlds(){
    var list=$('worldList');list.innerHTML='';
    if(worlds.length===0){
      var empty=document.createElement('div');empty.className='world-empty';
      empty.innerHTML='<div>还没有世界</div><div class="hint">点击下方按钮创建新世界</div>';
      list.appendChild(empty);return;
    }
    var sorted=worlds.slice().sort(function(a,b){return (b.lastPlayedAt||0)-(a.lastPlayedAt||0);});
    sorted.forEach(function(w){
      var card=document.createElement('div');card.className='world-card';
      /* 缩略图用草方块的三维图标（原版是存档截图，这里没有截图就用方块图标顶上，
         总比一块纯黑好看，也不是假数据） */
      var thumb=document.createElement('div');thumb.className='world-thumb';
      var thumbIcon=makeIcon(1);
      if(thumbIcon){thumbIcon.style.width='28px';thumbIcon.style.height='28px';thumb.appendChild(thumbIcon);}
      card.appendChild(thumb);
      var info=document.createElement('div');info.className='world-info';
      var name=document.createElement('div');name.className='name';name.textContent=w.name||'未命名';info.appendChild(name);
      var meta=document.createElement('div');meta.className='meta';
      var mt=document.createElement('span');mt.className='tag '+(w.gameMode||'survival');mt.textContent=modeLabel(w.gameMode);meta.appendChild(mt);
      var ts=document.createElement('span');ts.textContent=typeLabel(w.worldType);meta.appendChild(ts);
      var ss=document.createElement('span');ss.textContent='种子: '+w.seed;meta.appendChild(ss);
      var cc=document.createElement('span');
      var modCount=0;
      if(w.mods){for(var k in w.mods){for(var kk in w.mods[k])modCount++;}}
      cc.textContent='改动: '+modCount;
      meta.appendChild(cc);
      var tm=document.createElement('span');tm.textContent='游玩: '+fmtDate(w.lastPlayedAt);meta.appendChild(tm);
      info.appendChild(meta);card.appendChild(info);
      var actions=document.createElement('div');actions.className='world-actions-card';
      var eb=document.createElement('button');eb.className='mc-btn primary small';eb.textContent='进入';
      eb.addEventListener('click',function(){enterWorld(w);});actions.appendChild(eb);
      var db=document.createElement('button');db.className='mc-btn danger small';db.textContent='删除';
      db.addEventListener('click',function(){if(confirm('确定删除世界「'+(w.name||'未命名')+'」吗？')){var i=worlds.indexOf(w);if(i>=0)worlds.splice(i,1);saveWorlds();refreshWorlds();}});
      actions.appendChild(db);card.appendChild(actions);list.appendChild(card);
    });
  }
  $('worldBackBtn').addEventListener('click',function(){setAppState('mainMenu');});
  $('createWorldBtn').addEventListener('click',function(){
    $('newWorldName').value='新的世界';$('newWorldSeed').value='';
    setAG('createModeGroup','survival');setAG('createDifficultyGroup','normal');
    setAG('createTypeGroup','default');setTg('cheatToggle','off');setAppState('createWorld');
  });
  function setAG(gid,val){var btns=$(gid).querySelectorAll('.option-btn');for(var i=0;i<btns.length;i++)btns[i].classList.toggle('active',btns[i].getAttribute('data-value')===val);}
  function getAG(gid){var btns=$(gid).querySelectorAll('.option-btn');for(var i=0;i<btns.length;i++)if(btns[i].classList.contains('active'))return btns[i].getAttribute('data-value');return null;}
  function setTg(id,v){var el=$(id);el.setAttribute('data-value',v);el.querySelector('.label').textContent=(v==='on')?'开启':'关闭';}
  function getTg(id){return $(id).getAttribute('data-value')==='on';}
  ['createModeGroup','createDifficultyGroup','createTypeGroup'].forEach(function(gid){
    var btns=$(gid).querySelectorAll('.option-btn');
    for(var i=0;i<btns.length;i++)btns[i].addEventListener('click',function(){setAG(gid,this.getAttribute('data-value'));});
  });
  $('cheatToggle').addEventListener('click',function(){setTg('cheatToggle',this.getAttribute('data-value')==='on'?'off':'on');});
  $('createHeaderBack').addEventListener('click',function(){setAppState('worldSelect');});
  $('createCancelBtn').addEventListener('click',function(){setAppState('worldSelect');});
  $('createConfirmBtn').addEventListener('click',function(){
    var name=$('newWorldName').value.trim()||'新的世界';
    var ss=$('newWorldSeed').value.trim(),seed;
    if(ss==='')seed=Math.floor(Math.random()*99999999)+1;
    else{var n=parseInt(ss,10);
      if(!isNaN(n)&&String(n)===ss)seed=n;
      else{seed=0;for(var i=0;i<ss.length;i++)seed=(seed*31+ss.charCodeAt(i))|0;seed=Math.abs(seed)%99999999+1;}}
    var w={id:'w_'+Date.now().toString(36)+'_'+Math.random().toString(36).slice(2,8),
      name:name,seed:seed,gameMode:getAG('createModeGroup'),difficulty:getAG('createDifficultyGroup'),
      worldType:getAG('createTypeGroup'),cheats:getTg('cheatToggle'),
      createdAt:Date.now(),lastPlayedAt:0,playerPos:null,playerYaw:0,playerPitch:0,mods:{}};
    worlds.push(w);saveWorlds();enterWorld(w);
  });

  function serializeMods(){
    var out={};
    worldMods.forEach(function(m,k){
      var hasKey=false;
      for(var _ in m){hasKey=true;break;}
      if(hasKey)out[k]=m;
    });
    return out;
  }
  function deserializeMods(obj){
    worldMods.clear();
    if(!obj)return;
    for(var k in obj)worldMods.set(k,obj[k]);
  }
  /* 朝向表：键是世界坐标，值 0..5；只有非默认朝向的方块才会存进来 */
  function serializeOrient(){
    var out={};
    bOrient.forEach(function(d,k){out[k]=d;});
    return out;
  }
  function deserializeOrient(obj){
    bOrient.clear();
    if(!obj)return;
    for(var k in obj){
      var d=+obj[k];
      if(d>=0&&d<=5&&d!==ORIENT_DEFAULT)bOrient.set(k,d);
    }
  }
  function copyStack(s){return s?{id:s.id,count:s.count,dur:s.dur}:null;}
  function copyStacks(a){return a.map(copyStack);}
  function saveWorldNow(notify){
    if(!currentWorld||isMultiplayer)return false;
    if(inventoryOpen&&cursorItem)returnCursorToInv();
    currentWorld.saveVersion=2;
    currentWorld.playerPos={x:player.pos.x,y:player.pos.y,z:player.pos.z};
    currentWorld.playerYaw=yaw;currentWorld.playerPitch=pitch;
    currentWorld.gameMode=gameMode;
    currentWorld.lastPlayedAt=Date.now();
    currentWorld.mods=serializeMods();
    currentWorld.orient=serializeOrient();
    currentWorld.doors=Array.from(openDoors);
    currentWorld.worldTime=worldTime;
    currentWorld.crops=serializeCrops();
    currentWorld.playerState={health:player.health,hunger:player.hunger,saturation:player.saturation,
      exhaustion:player.exhaustion,air:player.air,xp:player.xp,spawn:player.spawn||null};
    currentWorld.inventory={hotbar:copyStacks(hotbarSlots),backpack:copyStacks(backpackSlots),
      armor:copyStacks(armorSlots),offhand:copyStack(offhandSlot)};
    var ok=saveWorlds();
    var status=$('saveState');
    if(status){status.textContent=ok?'已保存':'保存失败';status.style.color=ok?'#aaa':'#ff5555';}
    if(notify)addChat(ok?'✓ 世界已保存':'保存失败：浏览器存储空间不足，请立即导出备份',''+(ok?'success':'error'));
    if(!ok)toast('保存失败：请先导出世界备份');
    return ok;
  }
  window.addEventListener('pagehide',function(){if(currentWorld)saveWorldNow(false);});
  document.addEventListener('visibilitychange',function(){
    if(document.hidden){for(var k in keys)keys[k]=false;mouseHeld[0]=mouseHeld[2]=false;if(currentWorld)saveWorldNow(false);}
  });

  var roomsChannel=null;
  /* 房间列表出错/超时的统一收尾：给出原因 + 重试按钮，而不是一直卡在「正在加载…」 */
  function roomsFail(msg){
    var list=$('roomList');
    var st=$('roomServerStatus'); if(st)st.textContent='⚠ '+msg;
    list.innerHTML='<div class="room-empty"><div class="cloud-icon">⚠</div><div>'+msg+'</div>'+
      '<div class="hint">检查网络连接后重试</div></div>';
    var btn=document.createElement('button');
    btn.className='mc-btn small';btn.style.marginTop='12px';btn.textContent='重试';
    btn.addEventListener('click',function(){refreshRooms();});
    list.appendChild(btn);
  }
  function refreshRooms(){
    var list=$('roomList');
    list.innerHTML='<div class="room-empty"><div class="cloud-icon">☁</div><div>正在加载…</div></div>';
    if(!supabaseReady){
      $('roomServerStatus').textContent='离线';
      list.innerHTML='<div class="room-empty"><div class="cloud-icon">⚠</div><div>Supabase 未连接</div></div>';return;
    }
    $('roomServerStatus').textContent='☁ 已连接';

    var settled=false;
    function settle(){ if(settled)return false; settled=true; clearTimeout(timer); return true; }
    /* Supabase 请求在网络不通时会一直挂着，这里 8 秒兜底 */
    var timer=setTimeout(function(){ if(settle())roomsFail('连接超时'); },8000);

    var five=Date.now()-5*60*1000;
    sbClient.from('rooms').delete().lt('last_active',five).then(function(){}).catch(function(){});
    sbClient.from('rooms').select('*').eq('status','waiting').order('created_at',{ascending:false}).limit(50).then(function(res){
      if(!settle())return;
      if(res.error){roomsFail('加载失败：'+(res.error.message||'未知错误'));return;}
      renderRooms(res.data||[]);subscribeRooms();
    }).catch(function(err){
      if(!settle())return;
      roomsFail('加载失败：'+((err&&err.message)||'网络不可达'));
    });
  }
  function renderRooms(rooms){
    var list=$('roomList');list.innerHTML='';
    if(!rooms||rooms.length===0){list.innerHTML='<div class="room-empty"><div class="cloud-icon">☁</div><div>暂无房间</div><div class="hint">点击下方按钮创建</div></div>';return;}
    rooms.forEach(function(room){
      var card=document.createElement('div');card.className='room-card';
      var full=room.current_players>=room.max_players;
      if(full)card.classList.add('full');
      var icon=document.createElement('div');icon.className='room-icon';icon.textContent='▦';card.appendChild(icon);
      var info=document.createElement('div');info.className='room-info';
      var name=document.createElement('div');name.className='name';name.textContent=room.name;info.appendChild(name);
      var meta=document.createElement('div');meta.className='meta';
      var ps=document.createElement('span');ps.className='players'+(full?' full':'');ps.textContent='人数 '+room.current_players+' / '+room.max_players;meta.appendChild(ps);
      var hs=document.createElement('span');hs.textContent='房主: '+(room.host_name||'未知');meta.appendChild(hs);
      var ss=document.createElement('span');ss.textContent='种子: '+room.seed;meta.appendChild(ss);
      var ms=document.createElement('span');ms.textContent=modeLabel(room.game_mode);meta.appendChild(ms);
      info.appendChild(meta);card.appendChild(info);
      var actions=document.createElement('div');actions.className='room-actions';
      var jb=document.createElement('button');jb.className='mc-btn primary small';jb.textContent=full?'已满':'加入';jb.disabled=full;
      jb.addEventListener('click',function(){joinRoom(room);});actions.appendChild(jb);
      card.appendChild(actions);list.appendChild(card);
    });
  }
  function subscribeRooms(){
    if(!supabaseReady||roomsChannel)return;
    roomsChannel=sbClient.channel('rooms-list').on('postgres_changes',{event:'*',schema:'public',table:'rooms'},function(){
      if(appState==='multiplayer')refreshRooms();
    }).subscribe();
  }
  $('refreshRoomsBtn').addEventListener('click',function(){refreshRooms();});
  $('multiBackBtn').addEventListener('click',function(){setAppState('mainMenu');});
  var selSaveIdx=0;
  $('createRoomBtn').addEventListener('click',function(){
    if(worlds.length===0){toast('请先创建单人存档');return;}
    $('roomNameInput').value='我的房间';$('roomHostInput').value=myPlayerName;
    setAG('maxPlayersGroup','10');setAG('visibilityGroup','public');setTg('roomCheatToggle','on');
    selSaveIdx=0;refreshSaveList();setAppState('createRoom');
  });
  function refreshSaveList(){
    var list=$('saveListForRoom');list.innerHTML='';
    worlds.forEach(function(w,i){
      var card=document.createElement('div');
      card.className='save-card'+(i===selSaveIdx?' selected':'');
      var thumb=document.createElement('div');thumb.className='save-thumb';
      var tIcon=makeIcon(1);
      if(tIcon){tIcon.style.width='28px';tIcon.style.height='28px';thumb.appendChild(tIcon);}
      card.appendChild(thumb);
      var info=document.createElement('div');info.className='save-info';
      var name=document.createElement('div');name.className='name';name.textContent=w.name||'未命名';info.appendChild(name);
      var meta=document.createElement('div');meta.className='meta';
      meta.textContent=modeLabel(w.gameMode)+' · 种子 '+w.seed;info.appendChild(meta);
      card.appendChild(info);
      card.addEventListener('click',function(){selSaveIdx=i;refreshSaveList();});
      list.appendChild(card);
    });
  }
  ['maxPlayersGroup','visibilityGroup'].forEach(function(gid){
    var btns=$(gid).querySelectorAll('.option-btn');
    for(var i=0;i<btns.length;i++)btns[i].addEventListener('click',function(){setAG(gid,this.getAttribute('data-value'));});
  });
  $('roomCheatToggle').addEventListener('click',function(){setTg('roomCheatToggle',this.getAttribute('data-value')==='on'?'off':'on');});
  $('createRoomBackBtn').addEventListener('click',function(){setAppState('multiplayer');});
  $('createRoomCancelBtn').addEventListener('click',function(){setAppState('multiplayer');});
  $('createRoomConfirmBtn').addEventListener('click',function(){
    if(worlds.length===0){toast('没有可用存档');return;}
    var save=worlds[selSaveIdx];if(!save){toast('请选择存档');return;}
    if(!supabaseReady){toast('Supabase 未连接');return;}
    var rn=$('roomNameInput').value.trim()||'我的房间';
    var hn=$('roomHostInput').value.trim()||myPlayerName;
    var mp=parseInt(getAG('maxPlayersGroup'),10)||10;
    var vis=getAG('visibilityGroup')||'public';
    var ch=getTg('roomCheatToggle');
    myPlayerName=hn;storage.set('mc3d_player_name',hn);
    var roomData={name:rn,host_name:hn,seed:save.seed,world_type:save.worldType||'default',
      game_mode:save.gameMode||'survival',difficulty:save.difficulty||'normal',
      max_players:mp,current_players:1,status:'waiting',visibility:vis,cheats:ch,
      created_at:Date.now(),last_active:Date.now()};
    $('createRoomConfirmBtn').disabled=true;$('createRoomConfirmBtn').textContent='创建中...';
    sbClient.from('rooms').insert([roomData]).select().then(function(res){
      $('createRoomConfirmBtn').disabled=false;$('createRoomConfirmBtn').textContent='创建并进入';
      if(res.error){toast('创建失败：'+res.error.message);return;}
      var room=res.data[0];
      sbClient.from('room_players').insert([{room_id:room.id,player_name:hn,x:0.5,y:SEA_LEVEL+2,z:0.5}]).then(function(){
        enterMP(room,save,true);
      });
    });
  });
  function joinRoom(room){
    if(room.current_players>=room.max_players){toast('房间已满');return;}
    if(!supabaseReady){toast('Supabase 未连接');return;}
    var name=prompt('输入你的昵称：',myPlayerName);
    if(!name)return;
    myPlayerName=name.trim()||myPlayerName;storage.set('mc3d_player_name',myPlayerName);
    sbClient.from('rooms').update({current_players:room.current_players+1,last_active:Date.now()}).eq('id',room.id).then(function(){
      sbClient.from('room_players').insert([{room_id:room.id,player_name:myPlayerName,x:0.5,y:SEA_LEVEL+2,z:0.5}]).then(function(){
        var save={seed:room.seed,worldType:room.world_type,gameMode:room.game_mode,difficulty:room.difficulty};
        enterMP(room,save,false);
      });
    });
  }
  function enterMP(room,save,isHost){
    currentRoom=room;currentRoom.isHost=!!isHost;isMultiplayer=true;
    WORLD_SEED=save.seed;worldType=save.worldType||'default';difficulty=save.difficulty||'normal';
    worldMods.clear();
    clearAllChunks();setGameMode(save.gameMode||'survival');
    clearInventory();
    showLoad();setLoadProgress(0,1,'正在准备世界...');
    setTimeout(function(){
      spawnPlayer();
      var total=LOAD_RADIUS*2*LOAD_RADIUS*2;
      updateChunks(true,true);
      var steps=0;
      function step(){
        processDirty();
        var rem=dirtyChunks.size;
        setLoadProgress(total-rem,total,rem>0?'构建中... ('+rem+')':'完成');
        if(rem>0&&steps<400){steps++;requestAnimationFrame(step);}
        else{hideLoad();net.connect(room,isHost);setAppState('playing');
          addChat('已加入房间「'+escHtml(room.name)+'」'+(isHost?'（房主）':''),'success');
          updatePlayerList();}
      }
      step();
    },50);
  }
  function enterWorld(w){
    currentWorld=w;isMultiplayer=false;currentRoom=null;
    WORLD_SEED=w.seed;worldType=w.worldType||'default';difficulty=w.difficulty||'normal';
    deserializeMods(w.mods);
    deserializeOrient(w.orient);
    openDoors=new Set(Array.isArray(w.doors)?w.doors:[]);
    worldTime=(typeof w.worldTime==='number'&&isFinite(w.worldTime))?((w.worldTime%1)+1)%1:0.30;
    restoreCrops(w.crops);
    if(window.MCWorld)terrainCache=MCWorld.create({seed:WORLD_SEED,size:CHUNK_SIZE,height:WORLD_HEIGHT,minY:WORLD_MIN_Y,sea:SEA_LEVEL,worldType:worldType,sample:function(x,z){return tpRaw(x,z);}});
    clearAllChunks();setGameMode(w.gameMode||'survival');
    clearInventory();
    var savedInv=window.MCSurvival?MCSurvival.inventory(w.inventory,function(id){return !!(BLOCKS[id]||ITEMS[id]);}):null;
    if(savedInv){
      for(var si=0;si<9;si++)hotbarSlots[si]=savedInv.hotbar[si];
      for(var bi=0;bi<BACKPACK_SIZE;bi++)backpackSlots[bi]=savedInv.backpack[bi];
      for(var ai=0;ai<4;ai++)armorSlots[ai]=savedInv.armor[ai];
      offhandSlot=savedInv.offhand;
    }
    updateHotbarDisplay();
    showLoad();setLoadProgress(0,1,'正在准备世界...');
    setTimeout(function(){
      if(w.playerPos){
        player.pos.x=w.playerPos.x;player.pos.y=w.playerPos.y;player.pos.z=w.playerPos.z;
        yaw=w.playerYaw||0;pitch=w.playerPitch||0;
        player.vel.x=player.vel.y=player.vel.z=0;
        var ps=w.playerState||{};
        player.health=MCSurvival.clamp(typeof ps.health==='number'?ps.health:player.maxHealth,1,player.maxHealth);
        player.hunger=MCSurvival.clamp(typeof ps.hunger==='number'?ps.hunger:(typeof w.hunger==='number'?w.hunger:player.maxHunger),0,player.maxHunger);
        player.saturation=MCSurvival.clamp(typeof ps.saturation==='number'?ps.saturation:5,0,player.hunger);
        player.exhaustion=MCSurvival.clamp(typeof ps.exhaustion==='number'?ps.exhaustion:0,0,4);
        player.air=MCSurvival.clamp(typeof ps.air==='number'?ps.air:300,0,300);
        player.xp=ps.xp||{level:0,progress:0,total:0};player.spawn=ps.spawn||null;
        updateHP();updateHunger();drawArmorBar();updateXP();updateOxygen();
      }else spawnPlayer();
      var total=LOAD_RADIUS*2*LOAD_RADIUS*2;
      updateChunks(true,true);
      var steps=0;
      function step(){
        processDirty();
        var rem=dirtyChunks.size;
        setLoadProgress(total-rem,total,rem>0?'构建中... ('+rem+')':'完成');
        if(rem>0&&steps<400){steps++;requestAnimationFrame(step);}
        else{
          hideLoad();setAppState('playing');addChat('欢迎来到 '+escHtml(w.name),'system');
          /* 存档里的红石组件重新触发一次信号计算（mods 键是区块内局部坐标） */
          pistonSet.clear();pistonState.clear();
          worldMods.forEach(function(modsObj,cKey){
            var cp=cKey.split(','),ccx=+cp[0],ccz=+cp[1];
            for(var mk in modsObj){
              var pp=mk.split(','),v=modsObj[mk];
              var wx=ccx*CHUNK_SIZE+(+pp[0]),wy=+pp[1],wz=ccz*CHUNK_SIZE+(+pp[2]);
              if(isDecorId(v)||isRsSource(v)||v===318)
                rsDirty.add(rsKey(wx,wy,wz));
              /* 活塞：读档后重新纳入驱动列表（朝向未知时默认朝 +X） */
              if(isPistonLike(v)){pistonSet.add(wx+','+wy+','+wz);}
            }
          });
        }
      }
      step();
    },50);
  }
  function captureWorld(){
    if(!currentWorld||isMultiplayer)return;
    saveWorldNow(false);
  }
  $('resumeBtn').addEventListener('click',function(){setAppState('playing');});
  $('pauseOptionsBtn').addEventListener('click',function(){prevScreen='paused';setAppState('settings');});
  $('saveAndQuitBtn').addEventListener('click',function(){
    if(isMultiplayer){net.disconnect();isMultiplayer=false;currentRoom=null;clearAllChunks();setAppState('multiplayer');refreshRooms();}
    else{captureWorld();clearAllChunks();currentWorld=null;refreshWorlds();setAppState('worldSelect');}
  });

  /* 原版选项界面：两列网格，每格 150×20。左列图形、右列控制，
     跟原版「视频设置 / 控制」里那种一排 cycle 按钮 + 滑条的观感一致。 */
  var VOPT=[
    {key:'fov',label:'视角广度',type:'slider',min:30,max:110,step:1,
      fmt:function(v){return v+'°';}},
    {key:'sensitivity',label:'鼠标灵敏度',type:'slider',min:0.5,max:10,step:0.1,
      fmt:function(v){return Math.round(v*10)+'%';}},
    {key:'renderDistance',label:'渲染距离',type:'slider',min:2,max:32,step:2,
      fmt:function(v){return v+' 区块';}},
    {key:'invertMouse',label:'鼠标反转',type:'cycle',values:[0,1],
      fmt:function(v){return v?'开':'关';}},
    {key:'maxFramerate',label:'最大帧率',type:'slider',min:20,max:260,step:10,
      fmt:function(v){return v>=260?'无限':v+' fps';}},
    {key:'autoJump',label:'自动跳跃',type:'cycle',values:[0,1],
      fmt:function(v){return v?'开':'关';}},
    {key:'brightness',label:'亮度',type:'slider',min:0,max:100,step:1,
      fmt:function(v){return v+'%';}},
    {key:'viewBobbing',label:'视角摇晃',type:'cycle',values:[0,1],
      fmt:function(v){return v?'开':'关';}},
    {key:'guiScale',label:'界面尺寸',type:'cycle',values:[0,1,2,3,4],
      fmt:function(v){return v?'×'+v:'自动';}},
    {key:'showClouds',label:'云',type:'cycle',values:[0,1],
      fmt:function(v){return v?'开':'关';}},
    {key:'volume',label:'主音量',type:'slider',min:0,max:100,step:5,
      fmt:function(v){return v+'%';}},
    {key:'renderScale',label:'渲染精度',type:'slider',min:50,max:150,step:25,
      fmt:function(v){return v+'%';}},
    {key:'touchSneak',label:'触屏潜行按钮',type:'cycle',values:[0,1],
      fmt:function(v){return v?'显示':'隐藏';}}
  ];
  function buildSettings(){
    var grid=$('settingsGrid');if(!grid)return;
    grid.innerHTML='';
    VOPT.forEach(function(item){
      var el;
      if(item.type==='slider'){
        el=vSlider({key:item.key,label:item.label,min:item.min,max:item.max,
          step:item.step,fmt:item.fmt,onChange:function(v){onSet(item.key,v);}});
      }else{
        el=vCycle({key:item.key,label:item.label,values:item.values,fmt:item.fmt,
          onChange:function(v){onSet(item.key,v);}});
      }
      grid.appendChild(el);
    });
  }
  /* 打开界面时重画一遍：滑条把手位置依赖 offsetWidth，隐藏时量不到 */
  function refreshSettings(){
    var grid=$('settingsGrid');if(!grid)return;
    for(var i=0;i<grid.children.length;i++){
      var c=grid.children[i];
      if(c._paint)c._paint();
    }
  }
  function onSet(key,value){
    switch(key){
      case 'fov':camera.fov=value;camera.updateProjectionMatrix();break;
      case 'brightness':applyBrightness();break;
      case 'renderDistance':
        LOAD_RADIUS=Math.max(1,Math.min(16,Math.round(value/2)));
        if(appState==='playing'||appState==='paused')updateChunks(true);break;
      case 'showSun':sunMesh.visible=!!value;sunGlow.visible=!!value;break;
      case 'showClouds':if(cloudPlane)cloudPlane.visible=!!value;break;
      case 'volume':SFX_VOL=value/100;SFX_ON=value>0;break;
      case 'renderScale':applyRenderScale();break;
      case 'touchSneak':updateTouchOptions();break;
      case 'guiScale':layoutGuiLayer();refreshSettings();break;
    }
  }
  buildSettings();
  function closeSettings(){
    LOAD_RADIUS=Math.max(1,Math.min(16,Math.round(settings.renderDistance/2)));
    camera.fov=settings.fov;camera.updateProjectionMatrix();
    applyBrightness();saveSettings();
    if(prevScreen==='paused')setAppState('paused');else setAppState('mainMenu');
  }
  $('settingsDoneBtn').addEventListener('click',closeSettings);

  /* ═══ 物品栏系统 ═══ */
  var hotbarEl=$('hotbar');
  var selectedSlot=0;

  var hotbarSlots=[null,null,null,null,null,null,null,null,null];
  var BACKPACK_SIZE=27;
  var backpackSlots=[];
  for(var _bi=0;_bi<BACKPACK_SIZE;_bi++)backpackSlots.push(null);

  var craftGrid=[null,null,null,null,null,null,null,null,null];
  var armorSlots=[null,null,null,null];

  var cursorItem=null;
  var invMouseX=0,invMouseY=0;

  var CREATIVE_CATS=[];
  (function buildCreativeCats(){
    var defs=[
      {id:'building',name:'建筑方块'},{id:'decoration',name:'装饰方块'},
      {id:'redstone',name:'红石'},{id:'nature',name:'自然方块'},
      {id:'tools',name:'工具'},{id:'combat',name:'战斗'},
      {id:'food',name:'食物'},{id:'materials',name:'材料'},{id:'misc',name:'杂项'}
    ];
    var map={};defs.forEach(function(d){map[d.id]=d;d.items=[];});
    ALL_BLOCK_IDS.forEach(function(id){
      var b=BLOCKS[id];if(!b)return;
      var c=b.cat||'nature';
      (map[c]||map.misc).items.push(id);
    });
    Object.keys(ITEMS).forEach(function(k){
      var id=Number(k),it=ITEMS[id];
      (map[it.cat]||map.misc).items.push(id);
    });
    /* ★ 去重：数据里有历史遗留的重复条目（红石块 186/317、活塞 319/320、
       蛋糕 344/1158、皮革、末影珍珠、岩浆膏、干海带…）。
       创造栏按「英文名 + 中文名」只保留第一次出现的那条；
       id 本身不动，旧存档里已放置的方块不受影响。 */
    var used={};
    defs.forEach(function(d){
      d.items=d.items.filter(function(id){
        var it=BLOCKS[id]||ITEMS[id];
        if(!it)return false;
        /* 皮革盔甲的染色叠加层是纯透明贴图，原版也不单独显示 */
        if(/_overlay$/.test(it.eng||''))return false;
        var key=(it.eng||'')+'|'+it.name;
        if(used[key])return false;
        used[key]=1;return true;
      });
    });
    defs.forEach(function(d){if(d.items.length)CREATIVE_CATS.push(d);});
  })();
  var creativeCat=(CREATIVE_CATS[0]||{id:'building'}).id;
  var creativeSearch='';

  var invCursorEl=document.createElement('div');
  invCursorEl.className='inv-cursor';
  document.body.appendChild(invCursorEl);
  document.addEventListener('mousemove',function(e){
    invMouseX=e.clientX;invMouseY=e.clientY;
    if(invCursorEl&&invCursorEl.style.display==='block'){
      invCursorEl.style.left=invMouseX+'px';
      invCursorEl.style.top=invMouseY+'px';
    }
  });

  /* ═══════════════════════════════════════════════════
     ★ 物品图标：照原版 ItemRenderer 的做法，把方块的「模型」用正交投影画出来。

     原版 GUI 里物品的变换是模型自带的 display.gui：
         rotateY(225°) → rotateX(30°) → scale(0.625)，正交投影
     也就是说看到的永远是「顶面 + 两个侧面」，跟游戏里看到的是同一个模型，
     台阶/楼梯/栅栏/火把这些不完整方块在图标里也就是它们本来的样子，
     而不是以前那种「把侧面贴图压成菱形」的近似。

     关键点：正交投影是线性变换，一个矩形面投到屏幕上仍然是**平行四边形**，
     正好可以用 canvas 的仿射变换精确贴图，所以不需要三角拆分，也没有插值误差。
     ═══════════════════════════════════════════════════ */
  var ICON_SIZE=32;                  /* 输出 canvas 边长（= GUI 内 16px 的 2 倍） */
  var ICON_UNIT=ICON_SIZE/16;        /* 1 个 GUI 像素 = 2 个 canvas 像素 */
  var ICON_S=0.625*ICON_SIZE;        /* 1 格方块 = 0.625*16 GUI 像素 → canvas 像素 */
  var ICON_CENTER=ICON_SIZE/2;
  var ICON_CACHE={};
  var ICON_SHADE={0:0.6,1:0.6,2:1.0,3:0.5,4:0.8,5:0.8}; /* 原版方向亮度：东西 0.6 / 顶 1 / 底 0.5 / 南北 0.8 */
  var SHADED_TILE={};
  /* 旋转常数：rotY(225°) 接 rotX(30°) */
  var ICO_CA=Math.cos(225*Math.PI/180),ICO_SA=Math.sin(225*Math.PI/180);
  var ICO_CB=Math.cos(30*Math.PI/180),ICO_SB=Math.sin(30*Math.PI/180);

  /* 方块单位坐标 → 图标像素坐标；同时返回深度（越大越靠近相机） */
  function iconProj(x,y,z){
    var X=x-0.5,Y=y-0.5,Z=z-0.5;
    var x1=X*ICO_CA+Z*ICO_SA, z1=-X*ICO_SA+Z*ICO_CA;
    var y2=Y*ICO_CB-z1*ICO_SB, z2=Y*ICO_SB+z1*ICO_CB;
    return {x:ICON_CENTER+x1*ICON_S,y:ICON_CENTER-y2*ICON_S,d:z2};
  }
  /* 带方向亮度的贴图小图（同一格贴图 × 4 档亮度，缓存起来） */
  function shadedTile(tile,lit){
    var key=tile+'|'+lit;
    if(SHADED_TILE[key])return SHADED_TILE[key];
    var c=document.createElement('canvas');c.width=TILE_PX;c.height=TILE_PX;
    var g=c.getContext('2d');g.imageSmoothingEnabled=false;
    var col=tile%ATLAS_COLS,row=Math.floor(tile/ATLAS_COLS);
    g.drawImage(atlasCanvas,col*TILE_PX,row*TILE_PX,TILE_PX,TILE_PX,0,0,TILE_PX,TILE_PX);
    if(lit<1){g.globalCompositeOperation='source-atop';g.fillStyle='rgba(0,0,0,'+(1-lit)+')';g.fillRect(0,0,TILE_PX,TILE_PX);}
    SHADED_TILE[key]=c;
    return c;
  }
  /* 把贴图上 (u1,v1)-(u2,v2)（0..16 原版坐标）这块，精确贴到投影后的平行四边形上。
     (a,w) 是这个面的参数坐标：a 沿 u 方向，w 沿「贴图从上到下」方向。 */
  function blitFace(g,img,u1,v1,u2,v2,pts,pa){
    var p0=pts[0],p1=pts[1],p3=pts[3],A0=pa[0],A1=pa[1],A3=pa[3];
    var d1x=A1[0]-A0[0],d1y=A1[1]-A0[1],d3x=A3[0]-A0[0],d3y=A3[1]-A0[1];
    var det=d1x*d3y-d1y*d3x;
    if(!det)return;
    var D1x=p1.x-p0.x,D1y=p1.y-p0.y,D3x=p3.x-p0.x,D3y=p3.y-p0.y;
    /* p = p0 + α*(p1-p0) + β*(p3-p0)，其中 (a,w) = A0 + α*d1 + β*d3 */
    var ax=(d3y*D1x-d1y*D3x)/det, ay=(d3y*D1y-d1y*D3y)/det;
    var wx=(-d3x*D1x+d1x*D3x)/det, wy=(-d3x*D1y+d1x*D3y)/det;
    var e=p0.x-ax*A0[0]-wx*A0[1], f=p0.y-ay*A0[0]-wy*A0[1];
    var sw=u2-u1,sh=v2-v1;
    if(sw<=0||sh<=0)return;
    g.save();
    g.setTransform(ax,ay,wx,wy,e,f);
    g.drawImage(img,
      (u1/16)*TILE_PX,(v1/16)*TILE_PX,(sw/16)*TILE_PX,(sh/16)*TILE_PX,
      0,0,1,1);
    g.restore();
  }
  /* 一组矩形面（每个面 = 4 个角 + tile + uv）按深度排序后画出 */
  function paintFaces(g,faces){
    faces.sort(function(A,B){return A.d-B.d;});
    for(var i=0;i<faces.length;i++){
      var F=faces[i];
      blitFace(g,shadedTile(F.tile,F.lit),F.u1,F.v1,F.u2,F.v2,F.p,F.a);
    }
  }
  function resolveTileOf(tile,fallback){
    if(typeof tile==='number')return tile;
    var t=TILE_OF[tile];
    return (t===undefined)?fallback:t;
  }
  /* 从原版模型元素出图标：与游戏内 pushModel 完全同一套 UV 推导 */
  function modelIconFaces(els,def){
    var out=[];
    for(var i=0;i<els.length;i++){
      var e=els[i];
      var q=[e[0]/16,e[1]/16,e[2]/16,e[3]/16,e[4]/16,e[5]/16];
      for(var j=0;j<e[6].length;j++){
        var fc=e[6][j],fi=fc[0],F=FACES[fi];
        var u1=fc[1],v1=fc[2],u2=fc[3],v2=fc[4];
        var tile=resolveTileOf(fc[5],def.side);
        var pts=[],pa=[],dsum=0;
        for(var k=0;k<4;k++){
          var c=F.corners[k],a=F.uvs[k][0],b=F.uvs[k][1];
          var px=c[0]?q[3]:q[0],py=c[1]?q[4]:q[1],pz=c[2]?q[5]:q[2];
          var pr=iconProj(px,py,pz);
          pts.push(pr);dsum+=pr.d;
          /* 原版 UV：v = v2 - b*(v2-v1)，所以 b=0 在 v2（下方），b=1 在 v1（上方）。
             贴图坐标 w 是从上往下数，故 w = 1-b。 */
          pa.push([a,1-b]);
        }
        out.push({p:pts,a:pa,tile:tile,lit:ICON_SHADE[fi],d:dsum/4,u1:u1,v1:v1,u2:u2,v2:v2});
      }
    }
    return out;
  }
  /* 没有模型时按形状兜底：局部箱体出六面，整块就是一个立方体 */
  function shapeIconFaces(def,boxes,sideTile,topTile,botTile){
    var out=[];
    for(var bi=0;bi<boxes.length;bi++){
      var q=boxes[bi];
      for(var fi=0;fi<6;fi++){
        var F=FACES[fi],pts=[],pa=[],dsum=0;
        var tile=(fi===2)?topTile:(fi===3)?botTile:sideTile;
        for(var k=0;k<4;k++){
          var c=F.corners[k];
          var px=c[0]?q[3]:q[0],py=c[1]?q[4]:q[1],pz=c[2]?q[5]:q[2];
          var pr=iconProj(px,py,pz);
          pts.push(pr);dsum+=pr.d;
          pa.push([F.uvs[k][0],1-F.uvs[k][1]]);
        }
        out.push({p:pts,a:pa,tile:tile,lit:ICON_SHADE[fi],d:dsum/4,u1:0,v1:0,u2:16,v2:16});
      }
    }
    return out;
  }
  /* 花草/作物：原版是两片十字面片（绕 Y 转 ±45°），图标里也一样 */
  function crossIconFaces(def){
    var h=0.45,dx=h*Math.SQRT1_2,dz=dx,out=[],tile=def.side;
    var quads=[
      [[0.5-dx,0,0.5-dz],[0.5+dx,0,0.5+dz],[0.5+dx,1,0.5+dz],[0.5-dx,1,0.5-dz]],
      [[0.5+dx,0,0.5-dz],[0.5-dx,0,0.5+dz],[0.5-dx,1,0.5+dz],[0.5+dx,1,0.5-dz]]
    ];
    for(var i=0;i<quads.length;i++){
      var q=quads[i],pts=[],dsum=0;
      /* 面片四角：(0,0)(1,0)(1,1)(0,1) —— 下面是 v2，上面是 v1 */
      for(var k=0;k<4;k++){
        var pr=iconProj(q[k][0],q[k][1],q[k][2]);
        pts.push(pr);dsum+=pr.d;
      }
      var pa=[[0,1],[1,1],[1,0],[0,0]];
      /* 正反两面都画，免得从背后看是空的 */
      out.push({p:pts,a:pa,tile:tile,lit:1.0,d:dsum/4,u1:0,v1:0,u2:16,v2:16});
      out.push({p:pts.slice().reverse(),a:pa.slice().reverse(),tile:tile,lit:0.85,d:dsum/4-0.001,u1:0,v1:0,u2:16,v2:16});
    }
    return out;
  }

  function makeIcon(bid){
    if(ICON_DIRTY)clearIconCache();
    if(ICON_CACHE[bid])return ICON_CACHE[bid];
    var def=BLOCKS[bid]||ITEMS[bid];
    if(!def)return null;
    var c=document.createElement('canvas');c.width=ICON_SIZE;c.height=ICON_SIZE;
    var g=c.getContext('2d');g.imageSmoothingEnabled=false;
    if(def.top!==undefined&&def.side!==undefined){
      /* 方块：有原版模型就用原版模型，没有就按形状兜底 */
      var faces=null;
      var mdl=MODELS[bid];
      if(mdl)faces=modelIconFaces(mdl,def);
      else{
        var sh=shapeOf(bid);
        if(sh.t==='cross')faces=crossIconFaces(def);
        else if(sh.t==='boxes'&&sh.b&&sh.b.length)faces=shapeIconFaces(def,sh.b,def.side,def.top,def.bottom!==undefined?def.bottom:def.side);
        else if(sh.t==='none')faces=null;
        else faces=shapeIconFaces(def,[[0,0,0,1,1,1]],def.side,def.top,def.bottom!==undefined?def.bottom:def.side);
      }
      if(faces&&faces.length)paintFaces(g,faces);
      ICON_CACHE[bid]=c;
      return c;
    }
    /* 纯物品：平面贴图（锤子/苹果这类本来就是一张图） */
    var tile=resolveTileOf(def.tile!==undefined?def.tile:0,0);
    var col=tile%ATLAS_COLS,row=Math.floor(tile/ATLAS_COLS);
    g.drawImage(atlasCanvas,col*TILE_PX,row*TILE_PX,TILE_PX,TILE_PX,0,0,ICON_SIZE,ICON_SIZE);
    ICON_CACHE[bid]=c;
    return c;
  }
  /* 贴图集准备好之后要清一次图标缓存（之前可能是用程序生成的占位贴图画的） */
  var ICON_DIRTY=false;
  function clearIconCache(){ICON_CACHE={};SHADED_TILE={};ICON_DIRTY=false;}
  /* ★ 耐久条：原版是把一条彩色细条叠在物品图标上 */
  function appendDurBar(parent,item){
    if(!item||item.dur==null)return;
    var meta=itemMeta(item.id);
    if(!meta||!meta.dur)return;
    var ratio=Math.max(0,Math.min(1,item.dur/meta.dur));
    var bar=document.createElement('span');
    bar.className='dur-bar';
    var fill=document.createElement('i');
    /* 原版：绿 → 黄 → 红 */
    var col=ratio>0.5?'#5bd75b':(ratio>0.25?'#e0c020':'#d02020');
    fill.style.background=col;
    fill.style.width=(ratio*100)+'%';
    bar.appendChild(fill);
    parent.appendChild(bar);
  }
  function durText(item){
    if(!item||item.dur==null)return '';
    var meta=itemMeta(item.id);
    if(!meta||!meta.dur)return '';
    return '（耐久 '+item.dur+'/'+meta.dur+'）';
  }

  function buildHotbar(){
    hotbarEl.innerHTML='';
    for(var i=0;i<9;i++)(function(idx){
      var slot=document.createElement('div');slot.className='slot';
      updHotSlot(slot,hotbarSlots[idx]);
      slot.addEventListener('click',function(){selectSlot(idx);});
      hotbarEl.appendChild(slot);
    })(i);
    selectSlot(0);
  }
  function updHotSlot(el,item){
    while(el.firstChild)el.removeChild(el.firstChild);
    if(item&&item.id&&item.count>0){
      var icon=makeIcon(item.id);
      if(icon){
        el.appendChild(icon);
        appendDurBar(el,item);
        if(item.count>1){
          var b=document.createElement('span');b.className='count';b.textContent=item.count;
          el.appendChild(b);
        }
        el.title=itemName(item.id)+' x'+item.count+durText(item);
      }
    }else el.title='空';
  }
  function updateHotbarDisplay(){
    for(var i=0;i<9;i++)if(hotbarEl.children[i])updHotSlot(hotbarEl.children[i],hotbarSlots[i]);
    updateHandItem();
  }
  function selectSlot(i){
    if(i<0||i>=9)return;
    selectedSlot=i;
    var kids=hotbarEl.children;
    for(var j=0;j<kids.length;j++)kids[j].classList.toggle('active',j===i);
    updateHandItem();
  }
  /* ★ 攻击冷却指示：原版用武器图标变暗表示蓄力进度 */
  function updateAttackVeil(){
    var slot=hotbarEl.children[selectedSlot];
    if(!slot)return;
    var veil=slot.querySelector('.cool-veil');
    var it=hotbarSlots[selectedSlot];
    var meta=it?itemMeta(it.id):null;
    if(!meta||!meta.tool||meta.kind!=='剑'){
      if(veil)veil.remove();
      return;
    }
    if(!veil){
      veil=document.createElement('span');veil.className='cool-veil';
      slot.appendChild(veil);
    }
    if(attackCooldown>=1){veil.style.display='none';return;}
    veil.style.display='block';
    veil.style.opacity=String(0.55*(1-attackCooldown));
  }
  buildHotbar();

  function getSelectedBlockId(){
    var item=hotbarSlots[selectedSlot];
    return item&&item.count>0?item.id:0;
  }
  /* 当前手持物品 id（用于工具判定） */
  function getSelectedItemId(){
    var item=hotbarSlots[selectedSlot];
    return item&&item.count>0?item.id:0;
  }

  function clearInventory(){
    for(var i=0;i<9;i++)hotbarSlots[i]=null;
    for(var j=0;j<BACKPACK_SIZE;j++)backpackSlots[j]=null;
    for(var k=0;k<9;k++)craftGrid[k]=null;
    for(var a=0;a<4;a++)armorSlots[a]=null;
    offhandSlot=null;cursorItem=null;
    updateHotbarDisplay();
  }

  /* ★ 新建物品堆：工具带耐久，且不可堆叠（stack=1） */
  function newStack(id,count){
    var st={id:id,count:count};
    var meta=itemMeta(id);
    if(meta&&meta.tool)st.dur=meta.dur;
    return st;
  }
  function addItem(bid,count){
    count=count||1;
    if(!BLOCKS[bid]&&!ITEMS[bid])return false;
    var max=maxStack(bid),i;
    for(i=0;i<9;i++){var s=hotbarSlots[i];
      if(s&&s.id===bid&&s.count<max){var a1=Math.min(max-s.count,count);s.count+=a1;count-=a1;updHotSlot(hotbarEl.children[i],s);if(count<=0)return true;}}
    for(i=0;i<BACKPACK_SIZE;i++){var b=backpackSlots[i];
      if(b&&b.id===bid&&b.count<max){var a2=Math.min(max-b.count,count);b.count+=a2;count-=a2;if(count<=0)return true;}}
    for(i=0;i<9;i++){if(!hotbarSlots[i]){var a3=Math.min(max,count);hotbarSlots[i]=newStack(bid,a3);count-=a3;updHotSlot(hotbarEl.children[i],hotbarSlots[i]);if(count<=0)return true;}}
    for(i=0;i<BACKPACK_SIZE;i++){if(!backpackSlots[i]){var a4=Math.min(max,count);backpackSlots[i]=newStack(bid,a4);count-=a4;if(count<=0)return true;}}
    toast('背包已满');
    return false;
  }

  function renderCursor(){
    if(!invCursorEl)return;
    if(!cursorItem||cursorItem.count<=0){
      invCursorEl.style.display='none';
      invCursorEl.innerHTML='';
      return;
    }
    invCursorEl.style.display='block';
    invCursorEl.innerHTML='';
    var icon=makeIcon(cursorItem.id);
    if(icon)invCursorEl.appendChild(icon);
    appendDurBar(invCursorEl,cursorItem);
    if(cursorItem.count>1){
      var c=document.createElement('span');
      c.className='cnt';c.textContent=cursorItem.count;
      invCursorEl.appendChild(c);
    }
    invCursorEl.style.left=invMouseX+'px';
    invCursorEl.style.top=invMouseY+'px';
  }

  /* ═══════════════════════════════════════════════════
     ★ 原版 GUI 屏幕

     面板贴图直接用 26.3 jar 里的 gui/container/*.png，
     槽位坐标照抄原版 InventoryScreen / CraftingScreen 的常量（不是量出来的近似）：
       合成 2×2   (98,18)+(18,18)       结果 (154,28)
       护甲       (8,8+18i)             副手 (77,62)
       背包/快捷   (8+18j, 84+18i) / (8+18i, 142)
       工作台 3×3 (30,17)+(18,18)       结果 (124,35)
     canvas 的逻辑坐标系就是 GUI 的 176×166，按整数倍放大，像素不糊。
     ═══════════════════════════════════════════════════ */
  var GUI_IMG={inv:new Image(),craft:new Image()};
  GUI_IMG.inv.src='../assets/mc-gui/gui_inventory.png';
  GUI_IMG.craft.src='../assets/mc-gui/gui_crafting.png';
  var invCanvas=$('invCanvas');
  var invCtx=invCanvas?invCanvas.getContext('2d'):null;
  var INV_W=176,INV_H=166,INV_S=2,invHoverIdx=-1;
  var offhandSlot=null;                 /* 副手：原版有这个格子，这里也能用 */
  function invPanelImg(){return craftTableOpen?GUI_IMG.craft:GUI_IMG.inv;}

  /* 面板内所有槽位（x/y 是 GUI 逻辑坐标） */
  function invSlots(){
    var out=[],i,n=craftSize();
    if(n===2){
      out.push({kind:'result',x:154,y:28});
      for(var cy=0;cy<2;cy++)for(var cx=0;cx<2;cx++)
        out.push({kind:'craft',idx:cy*2+cx,x:98+18*cx,y:18+18*cy});
      for(i=0;i<4;i++)out.push({kind:'armor',idx:i,x:8,y:8+18*i});
      out.push({kind:'offhand',idx:0,x:77,y:62});
    }else{
      out.push({kind:'result',x:124,y:35});
      for(var c3y=0;c3y<3;c3y++)for(var c3x=0;c3x<3;c3x++)
        out.push({kind:'craft',idx:c3y*3+c3x,x:30+18*c3x,y:17+18*c3y});
    }
    for(i=0;i<27;i++)out.push({kind:'inv',idx:i,arr:backpackSlots,shift:hotbarSlots,
      x:8+18*(i%9),y:84+18*Math.floor(i/9)});
    for(i=0;i<9;i++)out.push({kind:'inv',idx:i,arr:hotbarSlots,shift:backpackSlots,
      x:8+18*i,y:142});
    return out;
  }
  function invSlotItem(s){
    if(s.kind==='armor')return armorSlots[s.idx];
    if(s.kind==='offhand')return offhandSlot;
    if(s.kind==='craft')return craftGrid[s.idx];
    if(s.kind==='result')return craftResult;
    return s.arr[s.idx];
  }
  function invSlotSet(s,v){
    if(s.kind==='armor')armorSlots[s.idx]=v;
    else if(s.kind==='offhand')offhandSlot=v;
    else if(s.kind==='craft')craftGrid[s.idx]=v;
    else if(s.kind==='inv')s.arr[s.idx]=v;
  }

  /* 物品图标 + 数量 + 耐久条：全按原版位置（数量右下、耐久条 x+2,y+13） */
  function drawSlotContents(g,x,y,item){
    if(!item||!item.id||!item.count)return;
    var ic=makeIcon(item.id);
    if(ic)g.drawImage(ic,x,y,16,16);
    if(item.count>1){
      g.font='bold 8px ui-monospace,Menlo,Consolas,monospace';
      g.textAlign='right';g.textBaseline='alphabetic';
      g.fillStyle='#3f3f3f';g.fillText(String(item.count),x+17,y+10);
      g.fillStyle='#ffffff';g.fillText(String(item.count),x+16,y+9);
    }
    var meta=itemMeta(item.id);
    if(item.dur!=null&&meta&&meta.dur){
      var r=Math.max(0,Math.min(1,item.dur/meta.dur));
      g.fillStyle='#000000';g.fillRect(x+2,y+13,13,2);
      g.fillStyle=(r>0.5)?'#5bd75b':(r>0.25?'#e0c020':'#d02020');
      g.fillRect(x+2,y+13,Math.max(1,Math.round(13*r)),1);
      g.fillStyle='rgba(255,255,255,.45)';
      g.fillRect(x+2,y+13,Math.max(1,Math.round(13*r)),1);
    }
  }
  /* 玩家立绘：用皮肤正面拼一个 2D 小人（原版这里是渲染真实体，位置一致） */
  function drawPreviewInto(g,x,y,w,h){
    var ready=STEVE_IMG.complete&&STEVE_IMG.naturalWidth>0;
    var u=Math.min(h/32,(w-4)/16);
    var cx=x+w/2,top=y+(h-32*u)/2;
    function put(rect,dx,dy,dw,dh){
      if(ready)g.drawImage(STEVE_IMG,rect[0],rect[1],rect[2],rect[3],dx,dy,dw,dh);
      else{g.fillStyle='#9a9a9a';g.fillRect(dx,dy,dw,dh);}
    }
    put([8,8,8,8],    cx-4*u,   top,       8*u, 8*u);
    put([20,20,8,12], cx-4*u,   top+8*u,   8*u, 12*u);
    put([44,20,4,12], cx-8*u,   top+8*u,   4*u, 12*u);
    put([36,52,4,12], cx+4*u,   top+8*u,   4*u, 12*u);
    put([4,20,4,12],  cx-4*u,   top+20*u,  4*u, 12*u);
    put([20,52,4,12], cx,       top+20*u,  4*u, 12*u);
  }

  function fitInvCanvas(){
    /* 按整数倍放大（原版 guiScale 也是整数），像素才不会糊 */
    var s=Math.floor(Math.min((window.innerWidth*0.94)/INV_W,(window.innerHeight*0.78)/INV_H));
    INV_S=Math.max(1,Math.min(4,s||1));
    if(!invCanvas)return;
    invCanvas.width=INV_W*INV_S;invCanvas.height=INV_H*INV_S;
    invCanvas.style.width=(INV_W*INV_S)+'px';
    invCanvas.style.height=(INV_H*INV_S)+'px';
  }
  function drawInvScreen(){
    if(!invCtx||!inventoryOpen)return;
    var g=invCtx,crafting=craftTableOpen;
    g.setTransform(1,0,0,1,0,0);
    g.imageSmoothingEnabled=false;
    g.clearRect(0,0,invCanvas.width,invCanvas.height);
    g.setTransform(INV_S,0,0,INV_S,0,0);
    /* 面板底图：贴图里内容就在左上 176×166 */
    var img=invPanelImg();
    if(img.complete&&img.naturalWidth)g.drawImage(img,0,0,INV_W,INV_H,0,0,INV_W,INV_H);
    else{g.fillStyle='#c6c6c6';g.fillRect(0,0,INV_W,INV_H);}

    if(!crafting){
      drawPreviewInto(g,26,8,52,72);
    }else{
      /* 工作台面板左上角是空的，原版在这里写「合成」和「物品栏」 */
      g.font='8px ui-monospace,Menlo,Consolas,monospace';
      g.textAlign='left';g.textBaseline='alphabetic';
      g.fillStyle='#404040';
      g.fillText('合成',28,12);
      g.fillText('物品栏',8,80);
    }

    var slots=invSlots(),i;
    if(invHoverIdx>=0&&invHoverIdx<slots.length){
      var hv=slots[invHoverIdx];
      g.fillStyle='rgba(255,255,255,.55)';
      g.fillRect(hv.x,hv.y,16,16);
    }
    for(i=0;i<slots.length;i++){
      var s=slots[i];
      drawSlotContents(g,s.x,s.y,invSlotItem(s));
    }
    /* 鼠标上拿着的那一叠，原版也是画在 GUI 里（这里用 DOM 浮层，图层在 canvas 之上） */
  }

  /* 屏幕坐标 → 槽位序号 */
  function slotIndexAt(mx,my){
    var slots=invSlots();
    for(var i=0;i<slots.length;i++){
      var s=slots[i];
      if(mx>=s.x&&mx<s.x+16&&my>=s.y&&my<s.y+16)return i;
    }
    return -1;
  }

  /* 一趟快速移动：把一叠东西塞进另一组格子（原版 shift 点击） */
  function quickMove(s){
    var item=invSlotItem(s);
    if(!item||!item.id)return;
    /* 护甲：直接穿到对应护甲格 */
    if(s.kind==='inv'||s.kind==='craft'){
      var aslot=armorSlotOf(itemEng(item.id));
      if(aslot>=0&&!armorSlots[aslot]){
        armorSlots[aslot]={id:item.id,count:1,dur:item.dur};
        invSlotSet(s,null);
        drawArmorBar();refreshInvUI();
        return;
      }
    }
    var target=(s.kind==='inv')?s.shift:null;
    if(!target)target=(s.kind==='craft')?backpackSlots:null;
    if(!target)return;
    var max=maxStack(item.id),t;
    for(t=0;t<target.length&&item.count>0;t++){
      var ts=target[t];
      if(ts&&ts.id===item.id&&ts.count<max){
        var mv=Math.min(max-ts.count,item.count);
        ts.count+=mv;item.count-=mv;
      }
    }
    if(item.count<=0){invSlotSet(s,null);refreshInvUI();return;}
    for(t=0;t<target.length;t++){
      if(!target[t]){target[t]=newStack(item.id,Math.min(max,item.count));item.count-=target[t].count;break;}
    }
    if(item.count<=0)invSlotSet(s,null);
    refreshInvUI();
  }

  /* 槽位点击：与原版 AbstractContainerMenu 的语义一致 */
  function invSlotClick(s,e){
    var item=invSlotItem(s);
    /* 合成结果格：只读，取走才消耗材料 */
    if(s.kind==='result'){
      if(!craftResult)return;
      if(e.shiftKey){
        var guard=0;
        while(craftResult&&guard++<64){
          if(!addItem(craftResult.id,craftResult.count))break;
          consumeCraft();updateCraftResult();
        }
        refreshInvUI();return;
      }
      if(!craftOnceToCursor())return;
      consumeCraft();
      updateCraftResult();refreshInvUI();
      return;
    }
    if(e.shiftKey&&!cursorItem&&item&&item.id){quickMove(s);return;}

    if(e.button===2){
      /* 右键：空手取一半 / 手上有东西就放一个 */
      if(cursorItem){
        if(!item){
          invSlotSet(s,newStack(cursorItem.id,1));
          if(cursorItem.dur!=null)invSlotSet(s,{id:cursorItem.id,count:1,dur:cursorItem.dur});
          cursorItem.count--;
        }else if(item.id===cursorItem.id&&item.count<maxStack(item.id)){
          item.count++;cursorItem.count--;
        }
        if(cursorItem.count<=0)cursorItem=null;
      }else if(item){
        var half=Math.ceil(item.count/2);
        cursorItem={id:item.id,count:half,dur:item.dur};
        item.count-=half;
        if(item.count<=0)invSlotSet(s,null);
      }
    }else{
      /* 左键：同类合并，否则整格交换 */
      if(s.kind==='armor'||s.kind==='offhand'){
        /* 护甲格只收对应的护甲 */
        if(cursorItem&&s.kind==='armor'){
          var want=armorSlotOf(itemEng(cursorItem.id));
          if(want!==s.idx)return;
        }
        if(item&&!cursorItem){cursorItem=item;invSlotSet(s,null);}
        else if(cursorItem&&!item){invSlotSet(s,cursorItem);cursorItem=null;}
        else if(cursorItem&&item){
          var tmp=item;invSlotSet(s,cursorItem);cursorItem=tmp;
        }
      }else{
        var cmax=cursorItem?maxStack(cursorItem.id):64;
        if(cursorItem&&item&&cursorItem.id===item.id&&item.count+cursorItem.count<=cmax){
          item.count+=cursorItem.count;cursorItem=null;
        }else{
          invSlotSet(s,cursorItem);cursorItem=item||null;
        }
      }
    }
    if(invSlotItem(s)&&invSlotItem(s).count<=0)invSlotSet(s,null);
    refreshInvUI();
  }

  if(invCanvas){
    invCanvas.addEventListener('contextmenu',function(e){e.preventDefault();});
    invCanvas.addEventListener('pointerdown',function(e){
      if(!inventoryOpen)return;
      e.preventDefault();
      var r=invCanvas.getBoundingClientRect();
      var mx=(e.clientX-r.left)/INV_S,my=(e.clientY-r.top)/INV_S;
      var idx=slotIndexAt(mx,my);
      if(idx<0){
        /* 点在面板空白处：手上的东西放回背包（原版是丢到地上，这里没有掉落物实体） */
        if(cursorItem){returnCursorToInv();refreshInvUI();}
        return;
      }
      invSlotClick(invSlots()[idx],{shiftKey:e.shiftKey,button:e.button});
    });
    invCanvas.addEventListener('pointermove',function(e){
      if(!inventoryOpen)return;
      var r=invCanvas.getBoundingClientRect();
      var idx=slotIndexAt((e.clientX-r.left)/INV_S,(e.clientY-r.top)/INV_S);
      if(idx!==invHoverIdx){invHoverIdx=idx;drawInvScreen();}
    });
    invCanvas.addEventListener('pointerleave',function(){
      if(invHoverIdx!==-1){invHoverIdx=-1;drawInvScreen();}
    });
  }

  function buildCreativeGrid(){
    var grid=$('invGridCreative');
    grid.innerHTML='';
    var q=creativeSearch.trim().toLowerCase();
    var items;
    if(q){
      items=[];
      for(var a=0;a<ALL_BLOCK_IDS.length;a++){
        var id=ALL_BLOCK_IDS[a];
        if(itemName(id).toLowerCase().indexOf(q)>=0)items.push(id);
      }
      for(var _ik in ITEMS){
        var _iid=Number(_ik);
        if(itemName(_iid).toLowerCase().indexOf(q)>=0)items.push(_iid);
      }
    }else{
      var cat=null;
      for(var b=0;b<CREATIVE_CATS.length;b++)if(CREATIVE_CATS[b].id===creativeCat)cat=CREATIVE_CATS[b];
      if(!cat)cat=CREATIVE_CATS[0];
      items=cat.items;
    }
    if(items.length===0){
      var empty=document.createElement('div');
      empty.className='inv-empty';
      empty.textContent='没有找到匹配的物品';
      grid.appendChild(empty);
      return;
    }
    for(var j=0;j<items.length;j++)(function(id){
      var cell=document.createElement('div');
      cell.className='inv-cell';
      cell.title=itemName(id);
      var icon=makeIcon(id);
      if(icon)cell.appendChild(icon);
      cell.addEventListener('mousedown',function(e){
        e.preventDefault();e.stopPropagation();
        cursorItem=newStack(id,e.button===2?1:maxStack(id));
        renderCursor();
      });
      cell.addEventListener('contextmenu',function(e){e.preventDefault();});
      grid.appendChild(cell);
    })(items[j]);
  }
  function buildInvTabs(){
    var tabs=$('invTabs');
    tabs.innerHTML='';
    for(var i=0;i<CREATIVE_CATS.length;i++)(function(cat){
      var b=document.createElement('button');
      b.className='inv-tab'+(creativeCat===cat.id?' active':'');
      b.textContent=cat.name;
      b.addEventListener('click',function(){
        creativeCat=cat.id;
        creativeSearch='';
        $('invSearchInput').value='';
        buildInvTabs();
        buildCreativeGrid();
      });
      tabs.appendChild(b);
    })(CREATIVE_CATS[i]);
  }

  /* ═══════════════════════════════════════════════════
     ★ 合成：1.18 前全量配方（assets/mc-recipes-data.js）
       s = 有序（二维数组，0 为空）  l = 无序（材料列表）
       比对时先把网格和配方都裁掉空行空列，这样摆放位置自由。
     ═══════════════════════════════════════════════════ */
  var RECIPES=(window.MC_RECIPES||[]).slice();
  var RECIPE_BY_RESULT={};
  function trimRows(rows){
    var r0=99,r1=-1,c0=99,c1=-1,rh=rows.length,rw=rows[0]?rows[0].length:0;
    for(var y=0;y<rh;y++)for(var x=0;x<rw;x++){
      if(rows[y][x]){if(y<r0)r0=y;if(y>r1)r1=y;if(x<c0)c0=x;if(x>c1)c1=x;}
    }
    if(r1<0)return null;
    var out=[];
    for(var y2=r0;y2<=r1;y2++){
      var nr=[];
      for(var x2=c0;x2<=c1;x2++)nr.push(rows[y2][x2]||0);
      out.push(nr);
    }
    return out;
  }
  (function prepRecipes(){
    for(var i=0;i<RECIPES.length;i++){
      var r=RECIPES[i];
      if(r.s)r._t=trimRows(r.s);
      else if(r.l)r._k=r.l.slice().sort(function(a,b){return a-b;}).join(',');
      var rid=r.r[0];
      (RECIPE_BY_RESULT[rid]||(RECIPE_BY_RESULT[rid]=[])).push(r);
    }
  })();
  var craftTableOpen=false;
  function craftSize(){return craftTableOpen?3:2;}
  function currentCraftPattern(){
    var n=craftSize(),rows=[],ids=[];
    for(var y=0;y<n;y++){
      var row=[];
      for(var x=0;x<n;x++){
        var s=craftGrid[y*n+x];
        var id=(s&&s.count>0)?s.id:0;
        row.push(id);if(id)ids.push(id);
      }
      rows.push(row);
    }
    return {rows:rows,ids:ids,n:n};
  }
  function matchCraft(){
    var p=currentCraftPattern();
    if(!p.ids.length)return null;
    var pat=trimRows(p.rows);
    var key=p.ids.slice().sort(function(a,b){return a-b;}).join(',');
    for(var i=0;i<RECIPES.length;i++){
      var r=RECIPES[i];
      if(r.s){
        var t=r._t;if(!t)continue;
        if(t.length!==pat.length||t[0].length!==pat[0].length)continue;
        var ok=true;
        for(var y=0;y<t.length&&ok;y++)for(var x=0;x<t[0].length;x++){
          if((t[y][x]||0)!==(pat[y][x]||0)){ok=false;break;}
        }
        if(ok)return r;
      }else if(r.l&&r._k===key)return r;
    }
    return null;
  }
  var craftResult=null;
  function updateCraftResult(){
    var r=matchCraft();
    craftResult=r?{id:r.r[0],count:r.r[1]}:null;
  }
  function consumeCraft(){
    var n=craftSize();
    for(var i=0;i<n*n;i++){
      var s=craftGrid[i];
      if(s&&s.count>0){s.count--;if(s.count<=0)craftGrid[i]=null;}
    }
  }
  function craftOnceToCursor(){
    if(!craftResult)return false;
    if(cursorItem){
      if(cursorItem.id!==craftResult.id)return false;
      if(cursorItem.count+craftResult.count>maxStack(craftResult.id))return false;
      cursorItem.count+=craftResult.count;
    }else cursorItem=newStack(craftResult.id,craftResult.count);
    return true;
  }

  /* 配方书：列出「背包材料够」的配方，点一下自动摆进网格 */
  function invCount(id){
    var n=0,i;
    for(i=0;i<9;i++)if(hotbarSlots[i]&&hotbarSlots[i].id===id)n+=hotbarSlots[i].count;
    for(i=0;i<BACKPACK_SIZE;i++)if(backpackSlots[i]&&backpackSlots[i].id===id)n+=backpackSlots[i].count;
    return n;
  }
  function recipeNeeds(r){
    var need={};
    if(r.s){
      for(var y=0;y<r.s.length;y++)for(var x=0;x<r.s[y].length;x++){
        var id=r.s[y][x];if(id)need[id]=(need[id]||0)+1;
      }
    }else{
      for(var i=0;i<r.l.length;i++)need[r.l[i]]=(need[r.l[i]]||0)+1;
    }
    return need;
  }
  function recipeFits(r){
    var w=r.s?(r.s[0]||[]).length:r.l.length,h=r.s?r.s.length:1;
    return w<=craftSize()&&h<=craftSize();
  }
  function buildRecipeList(){
    var list=$('invRecipeList');if(!list)return;
    var title=$('invRecipeTitle');
    if(title)title.textContent='可用配方（'+craftSize()+'×'+craftSize()+'，点一下自动摆放）';
    list.innerHTML='';
    var shown=0;
    for(var key in RECIPE_BY_RESULT){
      var rs=RECIPE_BY_RESULT[key],best=null;
      for(var i=0;i<rs.length;i++){
        var r=rs[i];
        if(!recipeFits(r))continue;
        var need=recipeNeeds(r),ok=true;
        for(var id in need){if(invCount(Number(id))<need[id]){ok=false;break;}}
        if(ok&&!best)best=r;
      }
      if(!best)continue;
      shown++;
      if(shown>160)break;
      (function(r,outId){
        var chip=document.createElement('button');
        chip.className='recipe-chip';
        var ic=makeIcon(r.r[0]);
        if(ic)chip.appendChild(ic);
        var sp=document.createElement('span');
        sp.textContent=itemName(r.r[0])+(r.r[1]>1?' ×'+r.r[1]:'');
        chip.appendChild(sp);
        chip.title='点击把材料摆到合成格';
        chip.addEventListener('click',function(){fillCraftFromRecipe(r);});
        list.appendChild(chip);
      })(best,r.r[0]);
    }
    if(!shown){
      var empty=document.createElement('div');
      empty.style.cssText='font-size:11.5px;color:#565656;padding:6px 4px';
      empty.textContent='背包里暂时没有能凑齐的材料';
      list.appendChild(empty);
    }
  }
  function takeOneFromInv(id){
    var i;
    for(i=0;i<9;i++){var s=hotbarSlots[i];if(s&&s.id===id&&s.count>0){s.count--;if(s.count<=0)hotbarSlots[i]=null;updHotSlot(hotbarEl.children[i],hotbarSlots[i]);return true;}}
    for(i=0;i<BACKPACK_SIZE;i++){var b=backpackSlots[i];if(b&&b.id===id&&b.count>0){b.count--;if(b.count<=0)backpackSlots[i]=null;return true;}}
    return false;
  }
  function fillCraftFromRecipe(r){
    returnCraftToInv();
    if(cursorItem)returnCursorToInv();
    var n=craftSize();
    var cells=[];
    if(r.s){
      /* 有序：整体居中摆进网格 */
      var rh=r.s.length,rw=r.s[0].length;
      var oy=Math.floor((n-rh)/2),ox=Math.floor((n-rw)/2);
      for(var y=0;y<rh;y++)for(var x=0;x<rw;x++){
        var id=r.s[y][x];
        if(id)cells.push([(oy+y)*n+(ox+x),id]);
      }
    }else{
      for(var i2=0;i2<r.l.length;i2++)cells.push([i2,r.l[i2]]);
    }
    for(var k=0;k<cells.length;k++){
      if(!takeOneFromInv(cells[k][1]))break;
      craftGrid[cells[k][0]]=newStack(cells[k][1],1);
    }
    refreshInvUI();
  }

  /* 打开/刷新界面：原版 GUI 全部在 canvas 上重画，DOM 只留创造网格 */
  function buildInvUI(){
    var cp=$('invCreativePanel');
    if(cp)cp.style.display=(gameMode==='creative')?'flex':'none';
    fitInvCanvas();
    buildInvTabs();
    buildCreativeGrid();
    buildRecipeList();
    updateCraftResult();
    invHoverIdx=-1;
    drawInvScreen();
    renderCursor();
  }

  function refreshInvUI(){
    updateHotbarDisplay();
    updateCraftResult();
    buildRecipeList();
    drawInvScreen();
    renderCursor();
  }

  function returnCursorToInv(){
    if(!cursorItem||!cursorItem.id)return;
    var bid=cursorItem.id,remaining=cursorItem.count,max=maxStack(bid),i;
    for(i=0;i<9&&remaining>0;i++){
      var s=hotbarSlots[i];
      if(s&&s.id===bid&&s.count<max){var a1=Math.min(max-s.count,remaining);s.count+=a1;remaining-=a1;}
    }
    for(i=0;i<BACKPACK_SIZE&&remaining>0;i++){
      var b=backpackSlots[i];
      if(b&&b.id===bid&&b.count<max){var a2=Math.min(max-b.count,remaining);b.count+=a2;remaining-=a2;}
    }
    for(i=0;i<9&&remaining>0;i++){
      if(!hotbarSlots[i]){var a3=Math.min(max,remaining);hotbarSlots[i]=newStack(bid,a3);remaining-=a3;}
    }
    for(i=0;i<BACKPACK_SIZE&&remaining>0;i++){
      if(!backpackSlots[i]){var a4=Math.min(max,remaining);backpackSlots[i]=newStack(bid,a4);remaining-=a4;}
    }
    updateHotbarDisplay();
    cursorItem=null;
  }
  function returnCraftToInv(){
    for(var i=0;i<9;i++){
      if(craftGrid[i]&&craftGrid[i].id){
        var tmp=craftGrid[i];
        craftGrid[i]=null;
        var savedCursor=cursorItem;
        cursorItem=tmp;
        returnCursorToInv();
        cursorItem=savedCursor;
      }
    }
  }

  function toggleInv(){if(inventoryOpen)closeInv();else openInv();}
  function openInv(withTable){
    if(appState!=='playing')return;
    var wantTable=!!withTable;
    if(wantTable!==craftTableOpen){
      if(inventoryOpen)returnCraftToInv();
      craftTableOpen=wantTable;
    }
    inventoryOpen=true;
    inventoryScreen.classList.remove('hidden');
    $('crosshair').style.display='none';
    cursorItem=null;
    buildInvUI();
    if(document.pointerLockElement)document.exitPointerLock();
    mobileControls.classList.remove('show');
  }
  function closeInv(){
    if(!inventoryOpen)return;
    inventoryOpen=false;
    inventoryScreen.classList.add('hidden');
    returnCraftToInv();
    craftTableOpen=false;
    if(cursorItem)returnCursorToInv();
    renderCursor();
    if(gameMode!=='spectator')$('crosshair').style.display='block';
    if(appState==='playing'){
      if(isTouchUI)mobileControls.classList.add('show');
      else if(hasFine)lockPointer();
    }
  }
  inventoryScreen.addEventListener('click',function(e){if(e.target===inventoryScreen)closeInv();});
  (function(){
    var si=$('invSearchInput');
    if(si)si.addEventListener('input',function(e){
      creativeSearch=e.target.value||'';
      buildCreativeGrid();
    });
    /* 创造栏的搜索框只在创造模式出现，非创造模式别让它抢键盘 */
    if(si)si.addEventListener('focus',function(){if(gameMode!=='creative')si.blur();});
  })();
  /* 窗口尺寸变了要重新算缩放，否则画布会被拉伸 */
  window.addEventListener('resize',function(){
    layoutGuiLayer();
    if(!inventoryOpen)return;
    fitInvCanvas();
    drawInvScreen();
  });

  /* ★ 生命值 / 饥饿值：直接用 26.3 的 9×9 原版贴图，2 倍绘制 */
  var HEART={c:new Image(),f:new Image(),h:new Image()};
  HEART.c.src='../assets/mc-gui/heart_container.png';
  HEART.f.src='../assets/mc-gui/heart_full.png';
  HEART.h.src='../assets/mc-gui/heart_half.png';
  var FOOD={e:new Image(),f:new Image(),h:new Image()};
  FOOD.e.src='../assets/mc-gui/food_empty.png';
  FOOD.f.src='../assets/mc-gui/food_full.png';
  FOOD.h.src='../assets/mc-gui/food_half.png';

  var hpC=document.createElement('canvas');hpC.width=162;hpC.height=18;
  hpC.style.width='162px';hpC.style.height='18px';hpC.style.imageRendering='pixelated';
  $('healthBar').appendChild(hpC);
  var hpCtx=hpC.getContext('2d');
  hpCtx.imageSmoothingEnabled=false;

  function drawIcon(g,img,x,y){
    if(!img||!img.complete||!img.naturalWidth)return;
    g.drawImage(img,x,y,18,18);
  }
  /* 原版排版：10 个心，每个 9×9 图标按 8px 间距排（相邻重叠 1px），2 倍后步长 16 */
  function updateHP(){
    hpCtx.clearRect(0,0,hpC.width,hpC.height);
    if(gameMode!=='survival'&&gameMode!=='hardcore')return;
    for(var i=0;i<10;i++){
      var x=i*16,hp=player.health-i*2;
      drawIcon(hpCtx,HEART.c,x,0);
      if(hp>=2)drawIcon(hpCtx,HEART.f,x,0);
      else if(hp===1)drawIcon(hpCtx,HEART.h,x,0);
    }
  }
  var hunC=document.createElement('canvas');hunC.width=162;hunC.height=18;
  hunC.style.width='162px';hunC.style.height='18px';hunC.style.imageRendering='pixelated';
  $('hungerBar').appendChild(hunC);
  var hunCtx=hunC.getContext('2d');
  hunCtx.imageSmoothingEnabled=false;
  function updateHunger(){
    hunCtx.clearRect(0,0,hunC.width,hunC.height);
    if(gameMode!=='survival'&&gameMode!=='hardcore')return;
    for(var i=0;i<10;i++){
      var x=(9-i)*16,hp=player.hunger-i*2;
      drawIcon(hunCtx,FOOD.e,x,0);
      if(hp>=2)drawIcon(hunCtx,FOOD.f,x,0);
      else if(hp===1)drawIcon(hunCtx,FOOD.h,x,0);
    }
  }
  /* 护甲条：原版在血条上方，10 个图标 ×2 倍 */
  var ARMOR_IMG={e:new Image(),f:new Image(),h:new Image()};
  ARMOR_IMG.e.src='../assets/mc-gui/armor_empty.png';
  ARMOR_IMG.f.src='../assets/mc-gui/armor_full.png';
  ARMOR_IMG.h.src='../assets/mc-gui/armor_half.png';
  var arC=document.createElement('canvas');arC.width=162;arC.height=18;
  arC.style.width='162px';arC.style.height='18px';arC.style.imageRendering='pixelated';
  $('armorBar').appendChild(arC);
  var arCtx=arC.getContext('2d');
  arCtx.imageSmoothingEnabled=false;
  function drawArmorBar(){
    var pts=(gameMode==='survival'||gameMode==='hardcore')?armorPoints():0;
    $('armorBar').style.display=pts>0?'block':'none';
    arCtx.clearRect(0,0,arC.width,arC.height);
    if(pts<=0)return;
    for(var i=0;i<10;i++){
      var x=i*16,v=pts-i*2;
      drawIcon(arCtx,ARMOR_IMG.e,x,0);
      if(v>=2)drawIcon(arCtx,ARMOR_IMG.f,x,0);
      else if(v===1)drawIcon(arCtx,ARMOR_IMG.h,x,0);
    }
  }
  [ARMOR_IMG.e,ARMOR_IMG.f,ARMOR_IMG.h].forEach(function(img){img.onload=drawArmorBar;});
  /* 经验条：原版 xp_bg + xp_fill（182×5，2 倍）。当前还没有经验来源，先按 0 级画空槽 */
  var XPBG=new Image();XPBG.src='../assets/mc-gui/xp_bg.png';
  var XPFILL=new Image();XPFILL.src='../assets/mc-gui/xp_fill.png';
  var xpC=document.createElement('canvas');xpC.width=364;xpC.height=10;
  xpC.style.width='364px';xpC.style.height='10px';xpC.style.imageRendering='pixelated';
  $('xpBar').appendChild(xpC);
  var xpCtx=xpC.getContext('2d');
  xpCtx.imageSmoothingEnabled=false;
  function updateXP(){
    xpCtx.clearRect(0,0,xpC.width,xpC.height);
    if(XPBG.complete&&XPBG.naturalWidth)xpCtx.drawImage(XPBG,0,0,364,10);
    var lv=player.xp&&player.xp.level?player.xp.level:0;
    var prog=player.xp?player.xp.progress:0;
    if(XPFILL.complete&&XPFILL.naturalWidth&&prog>0)
      xpCtx.drawImage(XPFILL,0,0,Math.max(1,182*prog),5,0,0,Math.max(2,364*prog),10);
  }
  XPBG.onload=updateXP;XPFILL.onload=updateXP;
  /* 贴图是异步加载的，回来后补画一次 */
  [HEART.c,HEART.f,HEART.h,FOOD.e,FOOD.f,FOOD.h].forEach(function(img){
    img.onload=function(){updateHP();updateHunger();};
  });

  function getLook(){
    var cp=Math.cos(pitch);
    return {x:-Math.sin(yaw)*cp,y:Math.sin(pitch),z:-Math.cos(yaw)*cp};
  }
  function raycast(ox,oy,oz,dx,dy,dz,maxD){
    var x=Math.floor(ox),y=Math.floor(oy),z=Math.floor(oz);
    var sx=dx>0?1:(dx<0?-1:0),sy=dy>0?1:(dy<0?-1:0),sz=dz>0?1:(dz<0?-1:0);
    var tdx=sx!==0?Math.abs(1/dx):Infinity,tdy=sy!==0?Math.abs(1/dy):Infinity,tdz=sz!==0?Math.abs(1/dz):Infinity;
    var tmx=sx!==0?(sx>0?(x+1-ox):(ox-x))/Math.abs(dx):Infinity;
    var tmy=sy!==0?(sy>0?(y+1-oy):(oy-y))/Math.abs(dy):Infinity;
    var tmz=sz!==0?(sz>0?(z+1-oz):(oz-z))/Math.abs(dz):Infinity;
    var nrm={x:0,y:0,z:0};
    /* 红石线/火把/拉杆不实心但可以被准星选中（挖掉、右键拉杆） */
    function hitHere(xx,yy,zz){var bb=getBlock(xx,yy,zz);return isSolid(xx,yy,zz)||isDecorId(bb);}
    if(hitHere(x,y,z))return{x:x,y:y,z:z,normal:{x:0,y:1,z:0}};
    var t=0,g=0;
    while(t<=maxD&&g++<512){
      if(tmx<tmy){
        if(tmx<tmz){x+=sx;t=tmx;tmx+=tdx;nrm={x:-sx,y:0,z:0};}
        else{z+=sz;t=tmz;tmz+=tdz;nrm={x:0,y:0,z:-sz};}
      }else{
        if(tmy<tmz){y+=sy;t=tmy;tmy+=tdy;nrm={x:0,y:-sy,z:0};}
        else{z+=sz;t=tmz;tmz+=tdz;nrm={x:0,y:0,z:-sz};}
      }
      if(t>maxD)break;
      if(hitHere(x,y,z))return{x:x,y:y,z:z,normal:nrm};
    }
    return null;
  }
  function camHit(){var d=getLook();return raycast(camera.position.x,camera.position.y,camera.position.z,d.x,d.y,d.z,REACH);}
  function swing(){swingTime=SWING_DURATION;}

  /* ═══ 水流 ═══
     22 = 水源，23~29 = 流动水 level1~7。
     规则简化的原版逻辑：能往下就先往下；落不下去了才向四周摊，每摊一格稀一级，7 级停。 */
  var waterQ=[],waterQSet=Object.create(null),waterTimer=0;

  function queueWater(x,y,z){
    if(y<WORLD_MIN_Y||y>=WORLD_MAX_Y)return;
    var k=x+','+y+','+z;
    if(waterQSet[k])return;
    waterQSet[k]=1;waterQ.push([x,y,z]);
  }
  function queueWaterAround(x,y,z){
    queueWater(x+1,y,z);queueWater(x-1,y,z);queueWater(x,y+1,z);
    queueWater(x,y-1,z);queueWater(x,y,z+1);queueWater(x,y,z-1);
  }
  function spreadWater(x,y,z){
    var b=getBlock(x,y,z);
    if(!isWaterId(b))return;
    var lv=b-22;
    var below=getBlock(x,y-1,z);
    if(below===0){
      setBlock(x,y-1,z,23);markDirty(x,z);queueWater(x,y-1,z);
      return;
    }
    if(isWaterId(below)&&(below-22)>1){
      setBlock(x,y-1,z,23);markDirty(x,z);queueWater(x,y-1,z);
      return;
    }
    if(lv>=7)return;
    var dirs=[[1,0],[-1,0],[0,1],[0,-1]];
    for(var i=0;i<4;i++){
      var nx=x+dirs[i][0],nz=z+dirs[i][1];
      if(getBlock(nx,y,nz)!==0)continue;
      if(getBlock(nx,y-1,nz)===0)continue;   /* 下面悬空就先落下去，不悬空横流 */
      setBlock(nx,y,nz,22+lv+1);markDirty(nx,nz);queueWater(nx,y,nz);
    }
  }
  function waterTick(dt){
    waterTimer+=dt;
    if(waterTimer<0.22)return;
    waterTimer=0;
    var budget=800;
    while(waterQ.length&&budget-->0){
      var p=waterQ.shift();
      delete waterQSet[p[0]+','+p[1]+','+p[2]];
      spreadWater(p[0],p[1],p[2]);
    }
  }

  /* ═══════════════════════════════════════════════════
     ★ 红石信号（简化原版）
       源：拉杆·开(33)=15、红石火把(31)=15、红石块(317/186)=15
       红石线(30)：多源 BFS，每格衰减 1，可沿台阶上下爬 1 格
       红石灯(318)：渲染时检查 6 邻——有源或相邻亮线就点亮
       触发：setBlock 时把 27 邻域标记进 rsDirty，每帧限量重算
     ═══════════════════════════════════════════════════ */
  var wirePower=new Map(),rsDirty=new Set(),rsProcessing=false;
  function rsKey(x,y,z){return x+','+y+','+z;}
  function rsTouch(x,y,z){
    if(rsProcessing)return;
    for(var dx=-1;dx<=1;dx++)for(var dy=-1;dy<=1;dy++)for(var dz=-1;dz<=1;dz++)
      rsDirty.add(rsKey(x+dx,y+dy,z+dz));
  }
  /* 红石线的连通邻居：4 水平 + 上下各一层同列（爬台阶） */
  function wireNeighbors(x,y,z,cb){
    cb(x+1,y,z);cb(x-1,y,z);cb(x,y,z+1);cb(x,y,z-1);
    cb(x+1,y+1,z);cb(x-1,y+1,z);cb(x,y+1,z+1);cb(x,y+1,z-1);
    cb(x+1,y-1,z);cb(x-1,y-1,z);cb(x,y-1,z+1);cb(x,y-1,z-1);
  }
  /* 某格红石线的直接电源：6 邻里有源就是 15 */
  function directSourcePower(x,y,z){
    var n=[[1,0,0],[-1,0,0],[0,1,0],[0,-1,0],[0,0,1],[0,0,-1]];
    for(var i=0;i<6;i++){
      if(isRsSource(getBlock(x+n[i][0],y+n[i][1],z+n[i][2])))return 15;
    }
    return 0;
  }
  function lampPowered(x,y,z){
    var n=[[1,0,0],[-1,0,0],[0,1,0],[0,-1,0],[0,0,1],[0,0,-1]];
    for(var i=0;i<6;i++){
      var nx=x+n[i][0],ny=y+n[i][1],nz=z+n[i][2];
      if(isRsSource(getBlock(nx,ny,nz)))return true;
      if(getBlock(nx,ny,nz)===30&&(wirePower.get(rsKey(nx,ny,nz))||0)>0)return true;
    }
    return false;
  }
  /* 从一点出发重算整张红石线网络（多源 BFS，按原版衰减） */
  function recalcWireNet(sx,sy,sz){
    var seen={},cells=[],stack=[[sx,sy,sz]];
    seen[rsKey(sx,sy,sz)]=1;
    while(stack.length&&cells.length<1600){
      var c=stack.pop();
      if(getBlock(c[0],c[1],c[2])===30)cells.push(c);
      wireNeighbors(c[0],c[1],c[2],function(nx,ny,nz){
        var k=rsKey(nx,ny,nz);
        if(seen[k])return;
        seen[k]=1;
        if(getBlock(nx,ny,nz)===30)stack.push([nx,ny,nz]);
      });
    }
    /* 多源初始化 */
    var power={},q=[],head=0;
    for(var i=0;i<cells.length;i++){
      var p0=directSourcePower(cells[i][0],cells[i][1],cells[i][2]);
      if(p0>0){
        var k0=rsKey(cells[i][0],cells[i][1],cells[i][2]);
        power[k0]=p0;q.push(cells[i]);
      }
    }
    /* 衰减扩散 */
    while(head<q.length){
      var c2=q[head++],pc=power[rsKey(c2[0],c2[1],c2[2])];
      if(pc<=1)continue;
      wireNeighbors(c2[0],c2[1],c2[2],function(nx,ny,nz){
        if(getBlock(nx,ny,nz)!==30)return;
        var k=rsKey(nx,ny,nz),np=pc-1;
        if((power[k]||0)>=np)return;
        power[k]=np;q.push([nx,ny,nz]);
      });
    }
    /* 应用变化并刷新相邻区块（灯的亮灭靠邻面重绘） */
    for(var j=0;j<cells.length;j++){
      var c3=cells[j],k3=rsKey(c3[0],c3[1],c3[2]);
      var np2=power[k3]||0,op=wirePower.get(k3)||0;
      if(np2!==op){
        if(np2>0)wirePower.set(k3,np2);else wirePower.delete(k3);
        markDirty(c3[0],c3[2]);
        markDirty(c3[0]+1,c3[2]);markDirty(c3[0]-1,c3[2]);
        markDirty(c3[0],c3[2]+1);markDirty(c3[0],c3[2]-1);
      }
    }
    /* 起点已不是线（被挖掉）也要清强度 */
    if(getBlock(sx,sy,sz)!==30&&wirePower.has(rsKey(sx,sy,sz))){
      wirePower.delete(rsKey(sx,sy,sz));
      markDirty(sx,sz);
    }
  }
  function processRedstone(){
    if(rsDirty.size===0)return;
    rsProcessing=true;
    var budget=4,done=[];
    for(var key of rsDirty){
      if(budget--<=0)break;
      done.push(key);
      var p=key.split(','),x=+p[0],y=+p[1],z=+p[2];
      var b=getBlock(x,y,z);
      if(b===30)recalcWireNet(x,y,z);
      else if(isRsSource(b)||b===0||b===318||b===34){
        /* 源/灯变化或被移除：重算周围每张线网 */
        var touched={};
        wireNeighbors(x,y,z,function(nx,ny,nz){
          if(getBlock(nx,ny,nz)!==30)return;
          var k=rsKey(nx,ny,nz);
          if(touched[k])return;
          touched[k]=1;
          recalcWireNet(nx,ny,nz);
        });
        /* 源正上方/下方的线（直接贴着的）也重算 */
        if(isRsSource(b)){
          if(getBlock(x,y+1,z)===30&&!touched[rsKey(x,y+1,z)]){touched[rsKey(x,y+1,z)]=1;recalcWireNet(x,y+1,z);}
          if(getBlock(x,y-1,z)===30&&!touched[rsKey(x,y-1,z)]){touched[rsKey(x,y-1,z)]=1;recalcWireNet(x,y-1,z);}
        }
      }
    }
    for(var i=0;i<done.length;i++)rsDirty.delete(done[i]);
    rsProcessing=false;
  }

  /* ★ 破坏方块（公共方法） */
  function destroyBlock(x,y,z,b){
    setBlock(x,y,z,0);
    /* 门是上下两格：拆掉一半，另一半跟着消失（原版行为） */
    if(isDoorBlock(b)){
      var oy=-1;
      if(isDoorBlock(getBlock(x,y-1,z)))oy=y-1;
      else if(isDoorBlock(getBlock(x,y+1,z)))oy=y+1;
      if(oy>0){setBlock(x,oy,z,0);markDirty(x,z);}
      openDoors.delete(oKey(x,y,z));
      openDoors.delete(oKey(x,y-1,z));
      openDoors.delete(oKey(x,y+1,z));
    }
    sfxDig(b);
    markDirty(x,z);
    queueWaterAround(x,y,z);
    /* 掉落：工具等级不够就只挖不捡（原版规则）；红石装饰件还原成物品 */
    if(gameMode==='survival'||gameMode==='hardcore'){
      var held=getSelectedItemId();
      if(canHarvest(b,held)){
        if(window.HSRuntime)HSRuntime.drop(RS_DROPS[b]||b,rsDropCount(b),x+.5,y+.35,z+.5);
        else addItem(RS_DROPS[b]||b,rsDropCount(b));
      }
    }
    if(isMultiplayer&&net.connected)net.sendBlockChange(x,y,z,0);
  }

  /* ★ 手持工具耐久 -1；耐久耗尽则工具损坏消失 */
  function damageHeldTool(amount){
    var it=hotbarSlots[selectedSlot];
    if(!it||it.dur==null)return;
    it.dur-=amount;
    if(it.dur<=0){
      it.dur=0;
      updHotSlot(hotbarEl.children[selectedSlot],it);
      toast('「'+itemName(it.id)+'」已损坏');
      sfx('pop',0.5);
      hotbarSlots[selectedSlot]=null;
      updHotSlot(hotbarEl.children[selectedSlot],null);
      if(inventoryOpen)refreshInvUI();
    }else{
      updHotSlot(hotbarEl.children[selectedSlot],it);
      if(inventoryOpen)refreshInvUI();
    }
  }

  /* ★ 挖掘进度更新
     - 生存模式按「硬度 → 工具速度」计算耗时（原版公式）
     - 工具等级不足时挖得慢且不掉落
     - 按住左键期间持续挥手 */
  function updateBreaking(dt){
    swingCd=Math.max(0,swingCd-dt);
    if(!mouseHeld[0]||appState!=='playing'||inventoryOpen||chatOpen){breakProgress=0;breakTargetKey='';return;}
    if(gameMode==='spectator'||gameMode==='adventure'){breakProgress=0;breakTargetKey='';return;}
    breakTimer-=dt;
    /* ★ 准星对着动物时优先攻击（原版：左键攻击生物） */
    if(tryAttackAnimal()){breakProgress=0;breakTargetKey='';return;}
    var hit=camHit();
    if(!hit){breakProgress=0;breakTargetKey='';return;}
    var b=getBlock(hit.x,hit.y,hit.z);
    if(b===0||b===7){breakProgress=0;breakTargetKey='';return;}
    /* 手臂每 0.25 秒挥一次，和原版挖掘节奏一致 */
    if(swingCd<=0){swing();swingCd=0.25;}
    var key=hit.x+','+hit.y+','+hit.z;
    if(key!==breakTargetKey){breakTargetKey=key;breakProgress=0;}
    if(gameMode==='creative'){
      if(breakTimer<=0){
        breakTimer=0.20;
        destroyBlock(hit.x,hit.y,hit.z,b);swing();
      }
      return;
    }
    var held=getSelectedItemId();
    var bt=breakTimeFor(b,held);
    if(!isFinite(bt)){breakProgress=0;return;}
    /* 挖掘会累积疲劳（消耗饱和度/饥饿） */
    player.exhaustion+=dt*0.02;
    if(player.exhaustion>=4){
      player.exhaustion-=4;
      if(player.saturation>0)player.saturation--;
      else if(player.hunger>0)player.hunger--;
      updateHunger();
    }
    breakProgress+=dt/bt;
    if(breakProgress>=1){
      destroyBlock(hit.x,hit.y,hit.z,b);swing();
      /* 挖掉方块消耗 1 点耐久 */
      var meta=held?itemMeta(held):null;
      if(meta&&meta.tool)damageHeldTool(1);
      breakProgress=0;breakTargetKey='';
    }
  }

  /* ★ 进食：右键食物，恢复饥饿值与饱和度（原版：饱食度高时回复更快） */
  var eatCooldown=0;
  function tryEat(){
    if(eatCooldown>0)return false;
    var it=hotbarSlots[selectedSlot];
    if(!it||it.count<=0)return false;
    var meta=itemMeta(it.id);
    if(!meta||meta.food==null)return false;
    if(gameMode!=='survival'&&gameMode!=='hardcore'){toast('只有生存模式可以进食');return false;}
    if(player.hunger>=player.maxHunger&&meta.food>0){toast('你现在并不饿');return false;}
    eatCooldown=1.0;
    player.hunger=Math.min(player.maxHunger,player.hunger+meta.food);
    player.saturation=Math.min(player.hunger,player.saturation+(meta.sat||meta.food*0.6));
    it.count--;
    if(it.count<=0)hotbarSlots[selectedSlot]=null;
    updHotSlot(hotbarEl.children[selectedSlot],hotbarSlots[selectedSlot]);
    if(inventoryOpen)refreshInvUI();
    sfx('pop',0.6);
    updateHunger();
    toast('吃掉了「'+meta.name+'」');
    return true;
  }

  /* ═══════════════════════════════════════════════════
     ★ 地图：手持「地图」右键打开，显示以玩家为中心的地形俯视图
     ═══════════════════════════════════════════════════ */
  var mapOpen=false,mapZoom=2,mapCanvasEl=null,mapCtx=null,mapRedrawTimer=0;
  function openMap(){
    if(mapOpen)return;
    mapOpen=true;
    mouseHeld[2]=false;
    mapCanvasEl=$('mapCanvas');mapCtx=mapCanvasEl.getContext('2d');
    $('mapScreen').classList.add('show');
    $('crosshair').style.display='none';
    if(document.pointerLockElement)document.exitPointerLock();
    drawMap();
  }
  function closeMap(){
    if(!mapOpen)return;
    mapOpen=false;
    $('mapScreen').classList.remove('show');
    if(appState==='playing'&&gameMode!=='spectator')$('crosshair').style.display='block';
    if(appState==='playing'&&hasFine&&!isTouchUI){
      lockPointer();
    }
  }
  function drawMap(){
    if(!mapOpen||!mapCtx)return;
    var size=384;
    var px=Math.floor(player.pos.x),pz=Math.floor(player.pos.z);
    /* 缩放：1=每像素 2 格，2=每像素 1 格，3=每像素 0.5 格 */
    var scale=mapZoom===1?2:(mapZoom===2?1:0.5);
    var half=Math.floor(size/2);
    var img=mapCtx.createImageData(size,size);
    var d=img.data;
    for(var y=0;y<size;y++){
      for(var x=0;x<size;x++){
        var wx=px+Math.round((x-half)*scale);
        var wz=pz+Math.round((y-half)*scale);
        var p=tp(wx,wz);
        var info=BI[p.biome];
        var c=hexToRgb(info.color);
        /* 高度做明暗处理，山有阴影、海更暗 */
        var rel=(p.height-SEA_LEVEL)/40;
        var shade=1+Math.max(-0.45,Math.min(0.45,rel*0.5));
        var i=(y*size+x)*4;
        d[i]=Math.max(0,Math.min(255,c[0]*shade));
        d[i+1]=Math.max(0,Math.min(255,c[1]*shade));
        d[i+2]=Math.max(0,Math.min(255,c[2]*shade));
        d[i+3]=255;
      }
    }
    mapCtx.putImageData(img,0,0);
    /* 玩家标记 */
    mapCtx.fillStyle='#ff2b2b';
    mapCtx.fillRect(half-3,half-3,6,6);
    mapCtx.strokeStyle='#fff';mapCtx.lineWidth=1;
    mapCtx.strokeRect(half-4.5,half-4.5,9,9);
    $('mapInfo').textContent='中心 X '+px+' Z '+pz+' · 比例 1格='+(scale)+'像素';
  }
  function hexToRgb(h){
    h=h.replace('#','');
    return [parseInt(h.substr(0,2),16),parseInt(h.substr(2,2),16),parseInt(h.substr(4,2),16)];
  }
  $('mapCloseBtn').addEventListener('click',closeMap);
  $('mapZoomIn').addEventListener('click',function(){mapZoom=Math.min(3,mapZoom+1);drawMap();});
  $('mapZoomOut').addEventListener('click',function(){mapZoom=Math.max(1,mapZoom-1);drawMap();});

  function doPlace(){
    if(gameMode==='spectator')return;
    /* 手里拿的是食物 → 优先进食 */
    if(tryEat())return;
    /* 手里拿的是地图 → 打开地图 */
    var heldItem=hotbarSlots[selectedSlot];
    if(heldItem&&heldItem.count>0&&itemName(heldItem.id)==='地图'){openMap();return;}
    var hit=camHit();
    /* ★ 先用物品（护甲/弓/桶/剪刀/锹/锄/生成蛋…），再走放置逻辑 */
    if(tryUseItemByHand(hit)){swing();return;}
    if(!hit)return;
    /* ★ 右键拉杆：直接切换开关，不放置 */
    var tb=getBlock(hit.x,hit.y,hit.z);
    if(tb===32||tb===33){
      setBlock(hit.x,hit.y,hit.z,tb===32?33:32);
      markDirty(hit.x,hit.z);
      sfx('click',0.6);
      swing();
      return;
    }
    /* ★ 右键门：开/关（上下两格联动，开着的门板转 90°，人能走过去） */
    if(isDoorBlock(tb)){doorToggle(hit.x,hit.y,hit.z);return;}
    var x=hit.x+hit.normal.x,y=hit.y+hit.normal.y,z=hit.z+hit.normal.z;
    var cur=getBlock(x,y,z);
    if(cur!==0&&!isWaterId(cur))return;   /* 水可以被方块替换 */
    var bid=getSelectedBlockId();
    if(!bid||bid===0){toast('空手无法放置');return;}
    /* ★ 红石物品 → 对应装饰方块（红石粉→线、拉杆→开关、红石火把→火把） */
    var RS_PLACE={1011:30,326:32,327:31};
    if(RS_PLACE[bid])bid=RS_PLACE[bid];
    if(!BLOCKS[bid]){toast('这个物品不能放置');return;}
    /* 红石装饰件必须贴在实心方块上面 */
    if(isDecorId(bid)&&!isSolid(x,y-1,z)){toast('需要放在方块顶部');return;}
    if(gameMode==='survival'||gameMode==='hardcore'){
      var it=hotbarSlots[selectedSlot];
      if(!it||it.count<=0){toast('没有物品');return;}
    }
    if(gameMode==='survival'||gameMode==='hardcore'||gameMode==='adventure'){
      var p=player.pos;
      var ox=(x+1>p.x-PLAYER_HALF)&&(x<p.x+PLAYER_HALF);
      var oy=(y+1>p.y)&&(y<p.y+PLAYER_HEIGHT);
      var oz=(z+1>p.z-PLAYER_HALF)&&(z<p.z+PLAYER_HALF);
      if(ox&&oy&&oz)return;
    }
    setBlock(x,y,z,bid);markDirty(x,z);swing();
    queueWaterAround(x,y,z);
    var od=placeOrient(bid);
    if(od!==undefined)setOrient(x,y,z,od);
    if(isPistonLike(bid))pistonSet.add(x+','+y+','+z);
    /* 门占上下两格：上方空的话一并放下半扇 */
    if(isDoorBlock(bid)&&getBlock(x,y+1,z)===0){
      setBlock(x,y+1,z,bid);
      if(od!==undefined)setOrient(x,y+1,z,od);
      markDirty(x,z);
    }
    if(gameMode==='survival'||gameMode==='hardcore'){
      var it2=hotbarSlots[selectedSlot];
      if(it2){it2.count--;if(it2.count<=0)hotbarSlots[selectedSlot]=null;
        updHotSlot(hotbarEl.children[selectedSlot],hotbarSlots[selectedSlot]);}
    }
    sfxDig(bid);
    if(isMultiplayer&&net.connected)net.sendBlockChange(x,y,z,bid);
  }
  function applyDamage(amt,source){
    if(gameMode!=='survival'&&gameMode!=='hardcore')return;
    if(difficulty==='peaceful'&&source!=='drown')return;
    if(source==='mob'&&player.invuln>0)return;
    if(source==='mob')player.invuln=.55;
    var ap=armorPoints();
    if(ap>0)amt=amt*(1-Math.min(20,ap)/25);
    player.health-=amt;
    sfx('hit',0.6);
    if(window.HSRuntime)HSRuntime.hurt();
    drawArmorBar();
    if(player.health<=0){player.health=0;updateHP();onDeath();}
    else updateHP();
  }
  function onDeath(){
    /* 原版死亡界面：红黑渐变压暗世界，白字「你死了！」按 2 倍字号画在 y=30，
       下面两个按钮（重生 / 返回标题画面）在 height/4+72 与 +120，等玩家自己点 */
    setAppState('dead');
    deathScreen.classList.remove('hidden');
    layoutVanillaScreens();
    if(document.pointerLockElement)document.exitPointerLock();
    addChat('你死了！','error');
  }
  function respawnNow(){
    deathScreen.classList.add('hidden');
    spawnPlayer();updateChunks(true);updateHP();updateHunger();drawArmorBar();
    setAppState('playing');
  }

  /* ★ 饥饿机制（贴近原版）
     - 饱和度随时间下降，饱和度归零后开始扣饥饿值
     - 剧烈动作（疾跑/跳跃/挖掘/攻击）累积疲劳，疲劳满 4 点扣一点饥饿
     - 饥饿值 ≥ 18 时可以自然回血，但会消耗饱和度
     - 饥饿值 = 0 时持续掉血（普通难度 1 点 / 4 秒，困难更快）
  */
  function updateHungerSystem(dt,sprinting,moving,dist){
    if(gameMode!=='survival'&&gameMode!=='hardcore')return;
    if(difficulty==='peaceful')return;
    /* 饱和度自然衰减（不移动时也会缓慢下降） */
    if(player.saturation>0){
      player.saturation-=(sprinting?dt*0.6:(moving?dt*0.2:dt*0.08));
      if(player.saturation<0)player.saturation=0;
    }
    /* 疲劳累积 */
    var ex=0;
    if(sprinting) ex=dist*0.10;
    else if(moving) ex=dist*0.01;
    else ex=dt*0.008;
    player.exhaustion+=ex;
    if(player.exhaustion>=4){
      player.exhaustion-=4;
      if(player.saturation>0)player.saturation--;
      else if(player.hunger>0)player.hunger--;
      updateHunger();
    }
    /* 自然回血：需要饥饿值 ≥ 18 */
    if(player.hunger>=18&&player.health<player.maxHealth){
      player.hungerTimer+=dt;
      var need=(player.saturation>0)?3.5:4.5;
      if(player.hungerTimer>=need){
        player.hungerTimer=0;
        player.health=Math.min(player.maxHealth,player.health+1);
        if(player.saturation>0)player.saturation=Math.max(0,player.saturation-0.6);
        else player.exhaustion+=1;
        if(player.exhaustion>=4){
          player.exhaustion-=4;
          if(player.saturation>0)player.saturation--;
          else if(player.hunger>0)player.hunger--;
        }
        updateHP();updateHunger();
      }
    }else player.hungerTimer=0;
    /* 饥饿归零：持续掉血 */
    if(player.hunger<=0){
      player.starveTimer+=dt;
      var gap=(difficulty==='hard')?2.0:(difficulty==='normal'?4.0:4.0);
      if(player.starveTimer>=gap){
        player.starveTimer=0;
        applyDamage(1);
      }
    }else player.starveTimer=0;
  }

  /* ═══════════════════════════════════════════════════
     ★ 攻击冷却机制（原版 1.9 战斗）
       - 冷却值 0~1，攻击前需蓄满才打出满伤害
       - 伤害 = 基础伤害 × (0.2 + 0.8 × 冷却²)
       - 剑伤害最高，徒手 1 点
     ═══════════════════════════════════════════════════ */
  var attackCooldown=1, ATTACK_FULL=0.6;   /* 蓄满所需秒数（剑 0.6s，徒手更快） */
  function attackDamage(){
    var held=getSelectedItemId();
    var meta=held?itemMeta(held):null;
    var base=(meta&&meta.kind==='剑')?meta.dmg:1;
    var mul=0.2+0.8*attackCooldown*attackCooldown;
    return base*mul;
  }
  function updateAttackCooldown(dt){
    if(attackCooldown<1)attackCooldown=Math.min(1,attackCooldown+dt/ATTACK_FULL);
  }
  /* 命中动物：扣血 + 击退 */
  function hitAnimal(a,dmg,dirX,dirZ){
    a.health-=dmg;
    a.hurtTimer=0.35;
    a.vel.x+=dirX*5.5;a.vel.z+=dirZ*5.5;
    a.wanderTimer=3;
    a.targetSpeed=0;
    sfx('hit',0.5);
    if(a.health<=0){
      scene.remove(a.mesh);
      animals.splice(animals.indexOf(a),1);
      /* 掉落：猪→生猪排，牛→生牛肉，羊→生羊肉 */
      if(gameMode==='survival'||gameMode==='hardcore'){
        var drop=0;
        if(a.type==='pig')drop=findItemIdByName('生猪排');
        else if(a.type==='cow')drop=findItemIdByName('生牛肉');
        else if(a.type==='sheep')drop=findItemIdByName('生羊肉');
        if(drop){if(window.HSRuntime)HSRuntime.drop(drop,1,a.pos.x,a.pos.y+.5,a.pos.z);else addItem(drop,1);}
        if(window.HSRuntime)HSRuntime.gainXP(3);
      }
    }
  }
  var ITEM_ID_BY_NAME=null;
  function findItemIdByName(nm){
    if(!ITEM_ID_BY_NAME){
      ITEM_ID_BY_NAME={};
      for(var k in ITEMS)ITEM_ID_BY_NAME[ITEMS[k].name]=Number(k);
    }
    return ITEM_ID_BY_NAME[nm]||0;
  }
  /* 按英文名找方块 id（锹/锄换土、桶取水等用得到） */
  var BLOCK_ID_BY_ENG=null;
  function findBlockByEng(e){
    if(!BLOCK_ID_BY_ENG){
      BLOCK_ID_BY_ENG={};
      for(var k in BLOCKS)if(BLOCKS[k].eng&&BLOCK_ID_BY_ENG[BLOCKS[k].eng]===undefined)BLOCK_ID_BY_ENG[BLOCKS[k].eng]=Number(k);
    }
    return BLOCK_ID_BY_ENG[e]||0;
  }

  /* ═══════════════════════════════════════════════════
     ★ 物品功能：护甲 / 弓 / 桶 / 剪刀 / 锹 / 锄 / 生成蛋 / 末影珍珠
     ═══════════════════════════════════════════════════ */
  var armorSlots=[null,null,null,null];
  var ARMOR_POINTS={leather:[1,3,2,1],golden:[2,5,3,1],chainmail:[2,5,4,1],
    iron:[2,6,5,2],diamond:[3,8,6,3],netherite:[3,8,6,3]};
  function armorSlotOf(eng){
    if(!eng)return -1;
    if(/(helmet|_cap)$/.test(eng))return 0;
    if(/chestplate$/.test(eng))return 1;
    if(/leggings$/.test(eng))return 2;
    if(/boots$/.test(eng))return 3;
    return -1;
  }
  function armorPoints(){
    var pts=0;
    for(var i=0;i<4;i++){
      var s=armorSlots[i];if(!s||!s.id)continue;
      var eng=itemEng(s.id),hit=null;
      for(var k in ARMOR_POINTS){if(eng.indexOf(k)===0){hit=ARMOR_POINTS[k];break;}}
      if(hit)pts+=hit[i];
    }
    return pts;
  }
  /* 投掷物（箭 / 雪球 / 蛋）：简单抛物线，命中方块或动物就结算 */
  var projectiles=[],projectileGeo=null;
  function shootProjectile(kind,dir,power,dmg){
    if(!projectileGeo){
      projectileGeo=new THREE.BoxGeometry(0.08,0.08,0.6);
    }
    var mat=new THREE.MeshLambertMaterial({color:kind==='arrow'?0xd8d8d8:0xffffff});
    var mesh=new THREE.Mesh(projectileGeo,mat);
    mesh.position.set(player.pos.x,player.pos.y+EYE_HEIGHT-0.1,player.pos.z);
    mesh.lookAt(mesh.position.x+dir.x,mesh.position.y+dir.y,mesh.position.z+dir.z);
    scene.add(mesh);
    projectiles.push({mesh:mesh,kind:kind,dmg:dmg,life:0,
      pos:{x:mesh.position.x,y:mesh.position.y,z:mesh.position.z},
      vel:{x:dir.x*power,y:dir.y*power,z:dir.z*power}});
  }
  function updateProjectiles(dt){
    for(var i=projectiles.length-1;i>=0;i--){
      var pj=projectiles[i];
      pj.life+=dt;
      pj.vel.y-=GRAVITY*0.6*dt;
      pj.pos.x+=pj.vel.x*dt;pj.pos.y+=pj.vel.y*dt;pj.pos.z+=pj.vel.z*dt;
      pj.mesh.position.set(pj.pos.x,pj.pos.y,pj.pos.z);
      pj.mesh.lookAt(pj.pos.x+pj.vel.x,pj.pos.y+pj.vel.y,pj.pos.z+pj.vel.z);
      var dead=pj.life>8;
      if(!dead&&isSolid(Math.floor(pj.pos.x),Math.floor(pj.pos.y),Math.floor(pj.pos.z)))dead=true;
      if(!dead){
        for(var a=0;a<animals.length;a++){
          var an=animals[a];
          var dx=an.pos.x-pj.pos.x,dy=(an.pos.y+0.6)-pj.pos.y,dz=an.pos.z-pj.pos.z;
          if(dx*dx+dy*dy+dz*dz<0.8){
            var l=Math.sqrt(pj.vel.x*pj.vel.x+pj.vel.z*pj.vel.z)||1;
            hitAnimal(an,pj.dmg,pj.vel.x/l,pj.vel.z/l);
            dead=true;break;
          }
        }
      }
      if(dead){scene.remove(pj.mesh);projectiles.splice(i,1);}
    }
  }

  var useCd=0;
  /* 手持物品/方块交互；返回 true 表示这次右键已被消耗 */
  function tryUseItemByHand(hit){
    if(window.HSRuntime&&HSRuntime.useItem(hit))return true;
    var st=hotbarSlots[selectedSlot];
    if(!st||st.count<=0)return false;
    var eng=itemEng(st.id),nm=itemName(st.id);
    if(!eng)return false;
    var creative=(gameMode==='creative');
    var tb=hit?getBlock(hit.x,hit.y,hit.z):0;
    var teng=tb&&BLOCKS[tb]?(BLOCKS[tb].eng||''):'';

    function useOne(){
      if(creative)return;
      st.count--;if(st.count<=0)hotbarSlots[selectedSlot]=null;
      updHotSlot(hotbarEl.children[selectedSlot],hotbarSlots[selectedSlot]);
    }
    function replaceHeld(newId){
      var nid=findItemIdByName(newId);
      if(!nid)return;
      if(creative){hotbarSlots[selectedSlot]=newStack(nid,1);}
      else{st.id=nid;st.count=1;}
      updHotSlot(hotbarEl.children[selectedSlot],hotbarSlots[selectedSlot]);
    }

    /* 工作台 → 3×3 合成 */
    if(hit&&teng==='crafting_table'){openInv(true);return true;}

    /* 护甲：右键直接穿上 */
    var as=armorSlotOf(eng);
    if(as>=0){
      var old=armorSlots[as];
      armorSlots[as]={id:st.id,count:1,dur:st.dur===undefined?itemMeta(st.id).dur:st.dur};
      if(!creative)useOne();
      if(old)addItem(old.id,1);
      toast('已装备 '+nm);updateHP();drawArmorBar();return true;
    }

    /* 水桶 / 空桶 */
    if(eng==='water_bucket'&&hit){
      var wx=hit.x+hit.normal.x,wy=hit.y+hit.normal.y,wz=hit.z+hit.normal.z;
      if(getBlock(wx,wy,wz)===0){
        setBlock(wx,wy,wz,22);markDirty(wx,wz);queueWaterAround(wx,wy,wz);
        replaceHeld('桶');sfx('splash',0.6);return true;
      }
      return true;
    }
    if(eng==='bucket'&&hit){
      if(tb===22){
        setBlock(hit.x,hit.y,hit.z,0);markDirty(hit.x,hit.z);
        queueWaterAround(hit.x,hit.y,hit.z);
        replaceHeld('水桶');sfx('splash',0.6);return true;
      }
      /* 挤牛奶 */
      for(var ai=0;ai<animals.length;ai++){
        var an=animals[ai];
        if(an.type==='cow'&&Math.abs(an.pos.x-hit.x-0.5)<1.2&&Math.abs(an.pos.z-hit.z-0.5)<1.2){
          replaceHeld('牛奶桶');return true;
        }
      }
      return true;
    }

    /* 弓箭 */
    if(eng==='bow'){
      if(useCd>0)return true;
      if(!creative){
        var arrowId=findItemIdByName('箭');
        var have=arrowId?invCount(arrowId):0;
        if(!have){toast('没有箭了');useCd=0.4;return true;}
        for(var hi=0;hi<9&&have>0;hi++){var hs=hotbarSlots[hi];if(hs&&hs.id===arrowId){hs.count--;if(hs.count<=0)hotbarSlots[hi]=null;updHotSlot(hotbarEl.children[hi],hotbarSlots[hi]);have--;break;}}
      }
      var d=getLook();
      shootProjectile('arrow',d,26,5);
      sfx('click',0.5);useCd=0.6;swing();
      return true;
    }
    /* 末影珍珠：向前传送 6 格 */
    if(eng==='ender_pearl'){
      var d2=getLook();
      var tx=player.pos.x+d2.x*6,ty=player.pos.y+d2.y*6,tz=player.pos.z+d2.z*6;
      if(!isSolid(Math.floor(tx),Math.floor(ty),Math.floor(tz))&&!isSolid(Math.floor(tx),Math.floor(ty+1),Math.floor(tz))){
        player.pos.x=tx;player.pos.y=ty;player.pos.z=tz;player.vel.y=0;
      }
      useOne();sfx('click',0.6);return true;
    }
    /* 雪球 / 鸡蛋 */
    if(eng==='snowball'||eng==='egg'){
      var d3=getLook();
      shootProjectile(eng,d3,18,0.5);
      useOne();sfx('click',0.5);return true;
    }

    if(!hit)return false;

    /* 剪刀：剪树叶（直接掉树叶本体）、剪羊毛 */
    if(eng==='shears'){
      if(/_leaves$/.test(teng)){
        destroyBlock(hit.x,hit.y,hit.z,tb);addItem(tb,1);return true;
      }
      for(var si=0;si<animals.length;si++){
        var sh=animals[si];
        if(sh.type==='sheep'&&Math.abs(sh.pos.x-hit.x-0.5)<1.2&&Math.abs(sh.pos.z-hit.z-0.5)<1.2){
          var wool=findItemIdByName('白色羊毛');
          if(wool)addItem(wool,1);
          sh.hurtTimer=0.3;sfx('click',0.6);return true;
        }
      }
      return false;
    }
    /* 锹：草方块 → 土径；锄：草方块/泥土 → 耕地 */
    if(/shovel$/.test(eng)&&teng==='grass_block'){
      var pathId=findBlockByEng('dirt_path');
      if(pathId){setBlock(hit.x,hit.y,hit.z,pathId);markDirty(hit.x,hit.z);useOne();sfxDig(pathId);return true;}
    }
    if(/_hoe$/.test(eng)&&(teng==='grass_block'||teng==='dirt')){
      var farmId=findBlockByEng('farmland');
      if(farmId&&getBlock(hit.x,hit.y+1,hit.z)===0){
        setBlock(hit.x,hit.y,hit.z,farmId);markDirty(hit.x,hit.z);useOne();sfxDig(farmId);return true;
      }
    }
    /* 生成蛋 */
    if(/_spawn_egg$/.test(eng)){
      var t=eng.replace(/_spawn_egg$/,'');
      var allowed={pig:1,cow:1,sheep:1,chicken:1};
      if(!allowed[t]){toast('这个生物还没做');return true;}
      var sx=hit.x+hit.normal.x+0.5,sy=hit.y+hit.normal.y,sz=hit.z+hit.normal.z+0.5;
      spawnAnimalAt(t,sx,sy,sz);
      useOne();return true;
    }
    /* 打火石 */
    if(eng==='flint_and_steel'){toast('点火还没做');return true;}
    return false;
  }

  /* ★ 攻击判定：准星方向与动物包围球相交即命中（原版 3 格攻击距离） */
  var ATTACK_RANGE=3.0;
  function tryAttackAnimal(){
    if(window.HSRuntime&&HSRuntime.attack())return true;
    if(gameMode==='creative'||gameMode==='spectator')return false;
    if(attackCooldown<1)return false;   /* 冷却没好，打不动 */
    var d=getLook();
    var ox=camera.position.x,oy=camera.position.y,oz=camera.position.z;
    var best=null,bestT=1e9;
    for(var i=0;i<animals.length;i++){
      var a=animals[i];
      var cx=a.pos.x,cy=a.pos.y+0.7,cz=a.pos.z;
      var ex=cx-ox,ey=cy-oy,ez=cz-oz;
      var t=ex*d.x+ey*d.y+ez*d.z;
      if(t<0||t>ATTACK_RANGE)continue;
      var dx=ex-d.x*t,dy=ey-d.y*t,dz=ez-d.z*t;
      var dist=Math.sqrt(dx*dx+dy*dy+dz*dz);
      if(dist>0.9)continue;
      if(t<bestT){bestT=t;best=a;}
    }
    if(!best)return false;
    var dmg=attackDamage();
    var nx=best.pos.x-ox,nz=best.pos.z-oz;
    var nl=Math.hypot(nx,nz)||1;
    hitAnimal(best,dmg,nx/nl,nz/nl);
    /* 攻击消耗耐久：剑 2 点，其它工具 1 点 */
    var held=getSelectedItemId();
    var meta=held?itemMeta(held):null;
    if(meta&&meta.tool)damageHeldTool(meta.kind==='剑'?2:1);
    attackCooldown=0;                    /* 打出后重新蓄力 */
    player.exhaustion+=0.1;
    if(player.exhaustion>=4){
      player.exhaustion-=4;
      if(player.saturation>0)player.saturation--;
      else if(player.hunger>0)player.hunger--;
      updateHunger();
    }
    return true;
  }

  function physics(dt){
    var ix=0,iz=0;
    if(keys['w']||keys['arrowup'])iz-=1;
    if(keys['s']||keys['arrowdown'])iz+=1;
    if(keys['a']||keys['arrowleft'])ix-=1;
    if(keys['d']||keys['arrowright'])ix+=1;
    if(supportsTouch&&moveTouchId!==null){ix+=touchMoveX;iz+=touchMoveY;}
    var len=Math.hypot(ix,iz);
    if(len>0){ix/=len;iz/=len;}
    var sy=Math.sin(yaw),cy=Math.cos(yaw);
    var wdx=sy*iz+cy*ix,wdz=cy*iz-sy*ix;
    var isFly=(gameMode==='creative'||gameMode==='spectator')&&flying;
    /* 水里：脚或腰所在格是水。水方块不实心，所以能游进去 */
    var fb=getBlock(Math.floor(player.pos.x),Math.floor(player.pos.y+0.1),Math.floor(player.pos.z));
    var bb=getBlock(Math.floor(player.pos.x),Math.floor(player.pos.y+1.0),Math.floor(player.pos.z));
    var inWater=!isFly&&(isWaterId(fb)||isWaterId(bb));
    /* ★ 疾跑：Shift 或 双击 W */
    var sprint=(keys['shift']||sprintLock)&&!isFly;
    var speed=isFly?(keys['shift']?FLY_SPEED*1.7:FLY_SPEED):(sprint?RUN_SPEED:WALK_SPEED);
    if(inWater)speed*=0.55;
    var tvx=wdx*speed,tvz=wdz*speed;
    var accel=(player.onGround||isFly)?16:(inWater?8:4);
    var k=Math.min(1,accel*dt);
    player.vel.x+=(tvx-player.vel.x)*k;
    player.vel.z+=(tvz-player.vel.z)*k;
    if(isFly){
      var fy=0;
      if(keys[' '])fy+=1;
      if(keys['shift'])fy-=1;
      player.vel.y+=(fy*FLY_SPEED-player.vel.y)*Math.min(1,14*dt);
    }else{
      if(inWater){
        /* 水中：缓慢下沉，按住空格上浮（原版的游泳手感） */
        player.vel.y-=GRAVITY*0.22*dt;
        if(player.vel.y<-3.2)player.vel.y=-3.2;
        if(keys[' '])player.vel.y=Math.min(player.vel.y+26*dt,3.0);
        player.onGround=false;
      }else{
        if(keys[' ']&&player.onGround){player.vel.y=JUMP_VELOCITY;player.onGround=false;}
        if(settings.autoJump&&player.onGround){
          var moving0=Math.abs(player.vel.x)>0.5||Math.abs(player.vel.z)>0.5;
          if(moving0){
            var dx0=player.vel.x,dz0=player.vel.z,lh=Math.hypot(dx0,dz0);
            if(lh>0.5){
              var nx=dx0/lh,nz=dz0/lh;
              var fx=Math.floor(player.pos.x+nx*0.45),fz=Math.floor(player.pos.z+nz*0.45);
              var fy2=Math.floor(player.pos.y);
              if(isSolid(fx,fy2,fz)&&!isSolid(fx,fy2+1,fz)&&!isSolid(fx,fy2+2,fz)){
                player.vel.y=JUMP_VELOCITY;player.onGround=false;
              }
            }
          }
        }
        player.vel.y-=GRAVITY*dt;
        if(player.vel.y<-50)player.vel.y=-50;
      }
    }
    var prevX=player.pos.x,prevZ=player.pos.z;
    if(gameMode==='spectator'){
      player.pos.x+=player.vel.x*dt;player.pos.y+=player.vel.y*dt;player.pos.z+=player.vel.z*dt;
      player.onGround=false;
    }else{
      if(!isFly)stepUp(player.vel.x,player.vel.z);
      player.onGround=false;
      collide('x',player.vel.x*dt);collide('z',player.vel.z*dt);collide('y',player.vel.y*dt);
    }
    var movedDist=Math.hypot(player.pos.x-prevX,player.pos.z-prevZ);
    var movingSpeed=Math.hypot(player.vel.x,player.vel.z);
    if((gameMode==='survival'||gameMode==='hardcore')&&difficulty!=='peaceful'){
      if(!player.onGround&&player.vel.y<0){
        if(player.fallStartY===null)player.fallStartY=player.pos.y;
        else if(player.pos.y>player.fallStartY)player.fallStartY=player.pos.y;
      }else if(player.onGround&&player.fallStartY!==null){
        var dist=player.fallStartY-player.pos.y;
        if(dist>3&&!inWater)applyDamage(Math.floor(dist-3));
        player.fallStartY=null;
      }else if(player.onGround)player.fallStartY=null;
    }
    updateHungerSystem(dt,sprint,movingSpeed>0.8,movedDist);
    updateFootsteps(movedDist);
    if(player.pos.y<WORLD_MIN_Y-20){
      if(gameMode==='survival'||gameMode==='hardcore')applyDamage(20);
      if(player.health>0||gameMode==='creative'||gameMode==='spectator'||gameMode==='adventure'){
        spawnPlayer();updateChunks(true);
      }
    }
    var s2=Math.hypot(player.vel.x,player.vel.z);
    if(s2>0.8&&(player.onGround||isFly)){walkPhase+=dt*(s2*2.2);bobPhase+=dt*(s2*2.0);}
    else{walkPhase*=0.86;bobPhase*=0.86;}
  }

  /* ═══════════════════════════════════════════════════
     ★ 动物系统：猪 / 牛 / 羊
     ═══════════════════════════════════════════════════ */
  /* ═══════════════════════════════════════════════════
     ★ 音效：原版 26.3 资源包里抽出来的 ogg（assets/mc-sounds/）
     ═══════════════════════════════════════════════════ */
  var SFX_BASE='../assets/mc-sounds/';
  var SFX_FILES={
    dig_grass:['dig_grass1.ogg','dig_grass2.ogg','dig_grass3.ogg'],
    dig_stone:['dig_stone1.ogg','dig_stone2.ogg','dig_stone3.ogg'],
    dig_wood:['dig_wood1.ogg','dig_wood2.ogg','dig_wood3.ogg'],
    dig_sand:['dig_sand1.ogg','dig_sand2.ogg'],
    dig_snow:['dig_snow1.ogg','dig_snow2.ogg'],
    dig_gravel:['dig_gravel1.ogg','dig_gravel2.ogg'],
    step_grass:['step_grass1.ogg','step_grass2.ogg','step_grass3.ogg'],
    step_stone:['step_stone1.ogg','step_stone2.ogg','step_stone3.ogg'],
    step_wood:['step_wood1.ogg','step_wood2.ogg'],
    step_sand:['step_sand1.ogg','step_sand2.ogg'],
    step_snow:['step_snow1.ogg','step_snow2.ogg'],
    step_gravel:['step_gravel1.ogg','step_gravel2.ogg'],
    hit:['hit1.ogg','hit2.ogg','hit3.ogg'],
    click:['click1.ogg'],
    pop:['pop1.ogg'],
    pig:['pig1.ogg','pig2.ogg'],
    cow:['cow1.ogg','cow2.ogg'],
    sheep:['sheep1.ogg','sheep2.ogg'],
    chicken:['chicken1.ogg','chicken2.ogg']
  };
  var SFX_POOL={},SFX_ON=true,SFX_VOL=settings.volume/100;
  (function preloadSfx(){
    Object.keys(SFX_FILES).forEach(function(k){
      SFX_POOL[k]=SFX_FILES[k].map(function(f){
        var a=new Audio(SFX_BASE+f);
        a.preload='auto';
        return a;
      });
    });
  })();
  function sfx(name,vol){
    if(!SFX_ON)return;
    var pool=SFX_POOL[name];
    if(!pool||!pool.length)return;
    var a=pool[(Math.random()*pool.length)|0];
    try{
      a.currentTime=0;
      a.volume=(vol==null?SFX_VOL:vol);
      var pr=a.play();
      if(pr&&pr.catch)pr.catch(function(){});
    }catch(e){}
  }
  /* 方块 → 材质分组，决定用哪套挖掘/脚步音 */
  function sfxGroup(b){
    switch(b){
      case 1:case 2:case 5:case 12:case 14:return 'grass';
      case 4:case 8:case 13:return 'wood';
      case 6:case 11:return 'sand';
      case 10:case 15:return 'snow';
      default:return 'stone';
    }
  }
  function sfxDig(b){sfx('dig_'+sfxGroup(b));}
  function sfxStep(b){sfx('step_'+sfxGroup(b),0.32);}

  /* 走路脚步声：累计移动距离，每 1.6 格响一次 */
  var stepAccum=0;
  function updateFootsteps(dist){
    if(!player.onGround){stepAccum=0;return;}
    if(!(dist>0))return;
    stepAccum+=dist;
    if(stepAccum>=1.6){
      stepAccum=0;
      var b=getBlock(Math.floor(player.pos.x),Math.floor(player.pos.y)-0.3,Math.floor(player.pos.z));
      if(b)sfxStep(b);
    }
  }

  /* 动物叫声：每隔一会儿从附近的动物里挑一只叫一声 */
  var ambientSfxTimer=8;
  function updateAmbientSfx(dt){
    ambientSfxTimer-=dt;
    if(ambientSfxTimer>0)return;
    ambientSfxTimer=8+Math.random()*10;
    if(!animals.length)return;
    var a=animals[(Math.random()*animals.length)|0];
    if(!a||!a.pos)return;
    var dx=a.pos.x-player.pos.x,dy=a.pos.y-player.pos.y,dz=a.pos.z-player.pos.z;
    if(dx*dx+dy*dy+dz*dz<400)sfx(a.type,0.35);
  }

  /* ═══════════════════════════════════════════════════
     ★ 动物贴图：从原版 entity 皮肤里取样铺到方块上
     ═══════════════════════════════════════════════════ */
  var ANIMAL_SKIN={},WOOL_IMG=null,ANIMAL_MAT_CACHE={};
  (function preloadAnimalSkins(){
    var files={pig:'pig_temperate.png',cow:'cow_temperate.png',sheep:'sheep.png',chicken:'chicken_temperate.png'};
    Object.keys(files).forEach(function(k){
      var im=new Image();
      im.onload=function(){ANIMAL_SKIN[k]=im;};
      /* ★ dataURL 优先，避免 file:// 下 canvas 污染（同上） */
      im.src=(window.MC_ENT_B64&&MC_ENT_B64[files[k].slice(0,-4)])||'../assets/mc-entity/'+files[k];
    });
    var w=new Image();
    w.onload=function(){WOOL_IMG=w;};
    w.src=(window.MC_ENT_B64&&MC_ENT_B64.sheep_wool)||'../assets/mc-entity/sheep_wool.png';
  })();
  /* 每种动物各部位从哪张皮肤、哪个矩形取样（用方差扫描挑出的平整区，
     避免取到眼睛、鸡冠这类细节，贴到方块上才不会出现「满脸是眼」） */
  var ANIMAL_MAP={
    pig:    {body:['pig',      8, 2,8,8], legs:['pig',      8, 2,8,8]},
    cow:    {body:['cow',     28,12,8,8], legs:['cow',     28,12,8,8]},
    sheep:  {body:['wool',    48,15,8,8], legs:['sheep',   12, 0,8,8]},
    chicken:{body:['chicken',  6,12,8,8], legs:['chicken',  6,12,8,8]}
  };
  function cropTex(img,x,y,w,h){
    var c=document.createElement('canvas');
    c.width=w;c.height=h;
    var g=c.getContext('2d');
    g.imageSmoothingEnabled=false;
    g.drawImage(img,x,y,w,h,0,0,w,h);
    var t=new THREE.CanvasTexture(c);
    t.magFilter=THREE.NearestFilter;
    t.minFilter=THREE.NearestFilter;
    t.generateMipmaps=false;
    return t;
  }
  function animalMat(type,part,fallback){
    if(part==='accent')return new THREE.MeshLambertMaterial({color:fallback});
    var key=type+':'+part;
    if(ANIMAL_MAT_CACHE[key])return ANIMAL_MAT_CACHE[key];
    var spec=(ANIMAL_MAP[type]||{})[part];
    if(!spec)return new THREE.MeshLambertMaterial({color:fallback});
    var img;
    if(spec[0]==='wool')img=WOOL_IMG;
    else if(spec[0]==='sheep')img=ANIMAL_SKIN.sheep;
    else img=ANIMAL_SKIN[spec[0]];
    if(!img)return new THREE.MeshLambertMaterial({color:fallback});
    var m=new THREE.MeshLambertMaterial({map:cropTex(img,spec[1],spec[2],spec[3],spec[4])});
    ANIMAL_MAT_CACHE[key]=m;
    return m;
  }

  var animals=[];
  var MAX_ANIMALS=24;
  var animalSpawnTimer=3;

  function buildAnimal(type){
    var g=new THREE.Group();
    var mats={
      pig:{body:0xf0a8a8,accent:0xd08080,legs:0xd08080},
      cow:{body:0x3a2a1a,accent:0xf0e8d8,legs:0x2a1a0a},
      sheep:{body:0xf0f0f0,accent:0xd8d8d8,legs:0xc8c8c8}
    };
    var m=mats[type]||mats.pig;
    var bodyMat=animalMat(type,'body',m.body);
    var accentMat=animalMat(type,'accent',m.accent);
    var legMat=animalMat(type,'legs',m.legs);

    var bw=0.7,bh=0.6,bl=1.2;
    var body=new THREE.Mesh(new THREE.BoxGeometry(bw,bh,bl),bodyMat);
    body.position.y=0.9;g.add(body);

    /* 牛的花纹 */
    if(type==='cow'){
      var spot=new THREE.Mesh(new THREE.BoxGeometry(bw*0.5,bh*0.5,bl*0.3),accentMat);
      spot.position.set(0.15,1.0,0.1);g.add(spot);
      var spot2=new THREE.Mesh(new THREE.BoxGeometry(bw*0.4,bh*0.4,bl*0.25),accentMat);
      spot2.position.set(-0.18,0.85,-0.25);g.add(spot2);
    }
    /* 羊的蓬松 */
    if(type==='sheep'){
      for(var w=0;w<6;w++){
        var wool=new THREE.Mesh(new THREE.BoxGeometry(0.22,0.22,0.22),bodyMat);
        wool.position.set((Math.random()-0.5)*bw*1.1,1.05+(Math.random()-0.5)*0.15,(Math.random()-0.5)*bl*1.1);
        g.add(wool);
      }
    }

    var headW=bw*0.8,headH=bh*0.9,headL=bh*0.9;
    var head=new THREE.Mesh(new THREE.BoxGeometry(headW,headH,headL),bodyMat);
    head.position.set(0,0.95,-(bl/2+headL/2-0.1));g.add(head);

    var snout=new THREE.Mesh(new THREE.BoxGeometry(headW*0.6,headH*0.4,0.08),accentMat);
    snout.position.set(0,0.85,-(bl/2+headL-0.05));g.add(snout);

    /* 角（牛/羊） */
    if(type==='cow'||type==='sheep'){
      var hornMat=new THREE.MeshLambertMaterial({color:0xe8e0c8});
      var hornL=new THREE.Mesh(new THREE.BoxGeometry(0.08,0.08,0.15),hornMat);
      hornL.position.set(-headW/2,1.15,-(bl/2+headL/2-0.1));g.add(hornL);
      var hornR=hornL.clone();hornR.position.x=headW/2;g.add(hornR);
    }

    var eyeM=new THREE.MeshBasicMaterial({color:0x000000});
    var eye=new THREE.Mesh(new THREE.BoxGeometry(0.08,0.08,0.05),eyeM);
    eye.position.set(-0.15,1.0,-(bl/2+headL-0.05));g.add(eye);
    var eye2=eye.clone();eye2.position.x=0.15;g.add(eye2);

    var legs=[];
    var legPos=[[-0.25,-0.35],[0.25,-0.35],[-0.25,0.35],[0.25,0.35]];
    for(var i=0;i<4;i++){
      var leg=new THREE.Mesh(new THREE.BoxGeometry(0.2,0.6,0.2),legMat);
      leg.position.set(legPos[i][0],0.3,legPos[i][1]);
      g.add(leg);legs.push(leg);
    }
    return {group:g,legs:legs};
  }

  /* 在指定位置生成动物（生成蛋 / 自然生成共用） */
  function spawnAnimalAt(type,x,y,z){
    var data=buildAnimal(type);
    data.group.position.set(x,y,z);
    scene.add(data.group);
    animals.push({
      type:type,mesh:data.group,legs:data.legs,
      pos:{x:x,y:y,z:z},vel:{x:0,y:0,z:0},
      yaw:Math.random()*Math.PI*2,
      wanderTimer:Math.random()*5,targetSpeed:0,walkPhase:0,
      onGround:false,health:type==='sheep'?8:10,hurtTimer:0
    });
    return true;
  }

  function spawnAnimalNearPlayer(){
    for(var tries=0;tries<24;tries++){
      var ang=Math.random()*Math.PI*2;
      var dist=8+Math.random()*20;
      var ax=Math.floor(player.pos.x+Math.cos(ang)*dist);
      var az=Math.floor(player.pos.z+Math.sin(ang)*dist);
      var topY=WORLD_MAX_Y-1;
      for(var y=WORLD_MAX_Y-1;y>=WORLD_MIN_Y;y--){
        if(isSolid(ax,y,az)){topY=y;break;}
      }
      if(topY<WORLD_MIN_Y)continue;
      var ground=getBlock(ax,topY,az);
      if(ground!==1&&ground!==2&&ground!==10)continue;
      if(isSolid(ax,topY+1,az)||isSolid(ax,topY+2,az))continue;
      var type=['pig','cow','sheep'][Math.floor(Math.random()*3)];
      spawnAnimalAt(type,ax+0.5,topY+1,az+0.5);
      return true;
    }
    return false;
  }

  function updateAnimals(dt){
    updateAmbientSfx(dt);
    animalSpawnTimer-=dt;
    if(animals.length<MAX_ANIMALS&&animalSpawnTimer<=0){
      animalSpawnTimer=2.5;
      spawnAnimalNearPlayer();
    }
    for(var i=animals.length-1;i>=0;i--){
      var a=animals[i];
      var adx=a.pos.x-player.pos.x,adz=a.pos.z-player.pos.z;
      if(adx*adx+adz*adz>44*44){
        scene.remove(a.mesh);
        animals.splice(i,1);continue;
      }
      a.wanderTimer-=dt;
      if(a.wanderTimer<=0){
        a.wanderTimer=2+Math.random()*4;
        a.yaw=Math.random()*Math.PI*2;
        if(Math.random()<0.4)a.targetSpeed=0;
        else a.targetSpeed=0.9+Math.random()*0.6;
      }
      var sp=a.targetSpeed||0;
      var vx=-Math.sin(a.yaw)*sp,vz=-Math.cos(a.yaw)*sp;
      a.vel.x+=(vx-a.vel.x)*Math.min(1,4*dt);
      a.vel.z+=(vz-a.vel.z)*Math.min(1,4*dt);
      a.vel.y-=GRAVITY*dt;
      if(a.vel.y<-50)a.vel.y=-50;
      var oldX=a.pos.x,oldZ=a.pos.z;
      a.pos.x+=a.vel.x*dt;a.pos.z+=a.vel.z*dt;a.pos.y+=a.vel.y*dt;
      /* 简单碰撞 */
      a.onGround=false;
      var fx0=Math.floor(a.pos.x),fy0=Math.floor(a.pos.y),fz0=Math.floor(a.pos.z);
      if(isSolid(fx0,fy0,fz0)){
        a.pos.y=Math.floor(a.pos.y)+1;a.vel.y=0;a.onGround=true;
      }
      /* 墙 */
      var stepX=a.vel.x>0?0.4:-0.4;
      if(Math.abs(a.vel.x)>0.01&&isSolid(Math.floor(a.pos.x+stepX),Math.floor(a.pos.y),Math.floor(a.pos.z))){
        a.vel.x=0;a.wanderTimer=0;
      }
      var stepZ=a.vel.z>0?0.4:-0.4;
      if(Math.abs(a.vel.z)>0.01&&isSolid(Math.floor(a.pos.x),Math.floor(a.pos.y),Math.floor(a.pos.z+stepZ))){
        a.vel.z=0;a.wanderTimer=0;
      }
      /* 更新网格 */
      a.mesh.position.set(a.pos.x,a.pos.y,a.pos.z);
      a.mesh.rotation.y=a.yaw;
      var hsp=Math.hypot(a.vel.x,a.vel.z);
      if(hsp>0.05)a.walkPhase+=dt*hsp*10;
      var sw=Math.sin(a.walkPhase)*0.7;
      a.legs[0].rotation.x=sw;a.legs[1].rotation.x=-sw;
      a.legs[2].rotation.x=-sw;a.legs[3].rotation.x=sw;
    }
  }

  function updateHand(dt){
    var sx=0,sz=0;
    if(swingTime>0){
      swingTime-=dt;if(swingTime<0)swingTime=0;
      var t=1-swingTime/SWING_DURATION;
      /* 前段快、后段回收，像原版那样"砸"一下 */
      var s=Math.pow(Math.sin(t*Math.PI),0.75);
      sx=s*0.55;sz=-s*0.26;
    }
    var it=performance.now()/1000;
    var ix=Math.sin(it*1.6)*0.020,iy=Math.sin(it*1.1)*0.010,iz=Math.sin(it*0.9)*0.014;
    var ma=Math.min(0.05,Math.hypot(player.vel.x,player.vel.z)*0.010);
    var wx=Math.sin(walkPhase*2)*ma,wy=Math.cos(walkPhase)*ma*0.7;
    var lp=Math.min(1,dt*16);
    handPivot.rotation.x+=(handBaseRot.x+sx+ix+wx-handPivot.rotation.x)*lp;
    handPivot.rotation.y+=(handBaseRot.y+iz-handPivot.rotation.y)*lp;
    handPivot.rotation.z+=(handBaseRot.z+sz-handPivot.rotation.z)*lp;
    handPivot.position.x+=(handBasePos.x+iy-handPivot.position.x)*lp;
    handPivot.position.y+=(handBasePos.y+iy*0.6-handPivot.position.y)*lp;
    handPivot.position.z+=(handBasePos.z-handPivot.position.z)*lp;
    handPivot.visible=(gameMode!=='spectator');
  }

  var lastCX=null,lastCY=null,lastCZ=null,lastBiome=null;
  function updateHUD(){
    var cx=Math.floor(player.pos.x),cy=Math.floor(player.pos.y),cz=Math.floor(player.pos.z);
    if(cx!==lastCX||cy!==lastCY||cz!==lastCZ){
      $('hudCoord').textContent='X '+cx+' · Y '+cy+' · Z '+cz;
      lastCX=cx;lastCY=cy;lastCZ=cz;
    }
    var p=tp(cx,cz);
    if(p.biome!==lastBiome){
      lastBiome=p.biome;var info=BI[p.biome];
      $('hudBiomeName').textContent=info.name;
      $('hudBiomeDot').style.background=info.color;
    }
    if(debugHudOn){
      var look=camHit();
      var lk=$('hudLook');
      if(lk)lk.textContent='看向：'+(look?(itemName(getBlock(look.x,look.y,look.z))+' ('+look.x+','+look.y+','+look.z+')'):'-');
      var aa=$('hudArmor');
      if(aa)aa.textContent='护甲：'+armorPoints();
    }
    if(isMultiplayer&&currentRoom){
      $('hudOnline').style.display='block';
      $('hudOnline').textContent='联机 · '+currentRoom.name+' ('+(net.remotePlayers.size+1)+'/'+currentRoom.max_players+')'+(currentRoom.isHost?' [房主]':'');
    }else $('hudOnline').style.display='none';
    updateAttackVeil();
  }
  function updatePlayerList(){
    if(!isMultiplayer){$('playerList').innerHTML='';return;}
    var html='';
    html+='<div class="player-tag me">★ '+escHtml(myPlayerName)+' (你)'+(currentRoom&&currentRoom.isHost?' [房主]':'')+'</div>';
    net.remotePlayers.forEach(function(p){html+='<div class="player-tag">'+escHtml(p.name)+'</div>';});
    $('playerList').innerHTML=html;
  }

  var FIXED_STEP=1/120,accumulator=0,lastTime=performance.now();
  var fpsCounter=0,fpsTimer=0,fpsValue=0;
  var lastFrameTime=0,sunAngle=0;
  var autoSaveTimer=0;

  function updateSun(dt){
    sunAngle+=dt*0.05;
    var sx=Math.cos(sunAngle)*120;
    var sy=140+Math.sin(sunAngle*0.5)*40;
    var sz=Math.sin(sunAngle)*120;
    sunLight.position.set(sx,sy,sz);
    if(sunMesh.visible){
      sunMesh.position.set(sx*1.5,sy*1.5,sz*1.5);
      sunGlow.position.copy(sunMesh.position);
    }
    if(cloudPlane&&cloudPlane.visible){
      cloudPlane.position.x=(sunAngle*8)%160-80;
      cloudPlane.position.z=(sunAngle*4)%160-80;
    }
  }

  function updateCamera(){
    var by=0,bx=0;
    if(settings.viewBobbing){by=Math.sin(bobPhase*2)*0.022;bx=Math.cos(bobPhase)*0.014;}
    camera.position.set(player.pos.x+bx,player.pos.y+EYE_HEIGHT+by,player.pos.z);
    camera.rotation.x=pitch;camera.rotation.y=yaw;camera.rotation.z=0;
  }
  function updateUnderwaterState(){
    var hx=Math.floor(player.pos.x),hy=Math.floor(player.pos.y+EYE_HEIGHT),hz=Math.floor(player.pos.z);
    var u=isWaterId(getBlock(hx,hy,hz));
    if(u===underwater)return;
    underwater=u;
    var ov=$('waterOverlay');
    if(ov)ov.style.display=u?'block':'none';
  }

  function updateActions(dt){
    /* ★ 右键：仅按住时循环放置，mousedown 已单独触发过一次 */
    placeTimer-=dt;
    if(mouseHeld[2]&&placeTimer<=0){placeTimer=PLACE_COOLDOWN;doPlace();}
  }
  function updateHighlight(){
    if(gameMode==='spectator'||inventoryOpen||chatOpen){
      highlightMesh.visible=false;crackMesh.visible=false;setCrackStage(-1);return;
    }
    var hit=camHit();
    if(hit){
      highlightMesh.position.set(hit.x+0.5,hit.y+0.5,hit.z+0.5);
      highlightMesh.visible=true;
      /* ★ 挖掘进度：高亮框微微放大，方块表面叠裂纹 */
      if(breakProgress>0){
        highlightMesh.material.color.setHex(0xff7744);
        var s=1.004+breakProgress*0.03;
        highlightMesh.scale.set(s,s,s);
        var stage=Math.min(9,Math.floor(breakProgress*10));
        crackMesh.position.set(hit.x+0.5,hit.y+0.5,hit.z+0.5);
        crackMesh.visible=true;
        setCrackStage(stage);
      }else{
        highlightMesh.material.color.setHex(0x000000);
        highlightMesh.scale.set(1,1,1);
        crackMesh.visible=false;setCrackStage(-1);
      }
    }else{
      highlightMesh.visible=false;
      highlightMesh.material.color.setHex(0x000000);
      highlightMesh.scale.set(1,1,1);
      crackMesh.visible=false;setCrackStage(-1);
    }
  }
  function loop(now){
    requestAnimationFrame(loop);
    if(settings.maxFramerate>0&&settings.maxFramerate<260){
      var interval=1000/settings.maxFramerate;
      if(now-lastFrameTime<interval)return;
      lastFrameTime=now;
    }
    var dt=(now-lastTime)/1000;lastTime=now;
    if(dt>0.25)dt=0.25;if(dt<0)dt=0;
    fpsCounter++;fpsTimer+=dt;
    if(fpsTimer>=0.5){
      fpsValue=Math.round(fpsCounter/fpsTimer);
      $('hudFps').textContent='FPS '+fpsValue;
      fpsCounter=0;fpsTimer=0;
    }
    if(appState==='playing')updateDayNight(dt);
    if(appState==='playing'&&!inventoryOpen&&!chatOpen){
      accumulator+=dt;
      var iter=0;
      while(accumulator>=FIXED_STEP&&iter<20){physics(FIXED_STEP);accumulator-=FIXED_STEP;iter++;}
      if(iter>=20)accumulator=0;
      updateBreaking(dt);
      updateActions(dt);
      updateAnimals(dt);
      updateProjectiles(dt);
      if(useCd>0)useCd=Math.max(0,useCd-dt);
      updateAttackCooldown(dt);
      eatCooldown=Math.max(0,eatCooldown-dt);
      var pcx=Math.floor(player.pos.x/CHUNK_SIZE),pcz=Math.floor(player.pos.z/CHUNK_SIZE);
      if(pcx!==lastPCX||pcz!==lastPCZ)updateChunks();
      if(chunkGenTimer<=0){updateChunks(false);chunkGenTimer=.20;}else chunkGenTimer-=dt;
      updateVisibility(dt);
    }
    /* 红石/水流/区块重建不受「开背包」影响：否则站在物品栏里放红石不会有信号 */
    if(appState==='playing'){
      waterTick(dt);
      processRedstone();
      pistonTick();
      processDirty();
      if(window.HSRuntime)HSRuntime.update(dt);
    }
    updateLoadAnim(now);
    if(appState==='playing'&&!isMultiplayer&&currentWorld){
      autoSaveTimer+=dt;
      if(autoSaveTimer>=20){autoSaveTimer=0;saveWorldNow(false);}
    }
    if(dirtyChunks.size>0){
      chunkLoadingEl.classList.add('show');
      var total=LOAD_RADIUS*LOAD_RADIUS*4;
      var loaded=total-Math.min(dirtyChunks.size,total);
      $('chunkLoadingBar').style.width=((loaded/total)*100)+'%';
      $('chunkLoadingCount').textContent=Math.max(0,dirtyChunks.size);
    }else chunkLoadingEl.classList.remove('show');
    if(appState==='playing'||appState==='paused'||appState==='dead'){
      updateCamera();updateHand(dt);updateHighlight();updateHUD();updateUnderwaterState();
      if(window.HSRuntime)HSRuntime.frame(dt);
    }
    if(isMultiplayer&&net.connected)net.tick(now);
    if(mapOpen){mapRedrawTimer+=dt;if(mapRedrawTimer>0.5){mapRedrawTimer=0;drawMap();}}
    renderer.render(scene,camera);
  }

  (function(){
    var canvas=$('particles');if(!canvas)return;
    var ctx=canvas.getContext('2d'),parts=[];
    function resize(){canvas.width=window.innerWidth;canvas.height=window.innerHeight;}
    resize();window.addEventListener('resize',resize);
    for(var i=0;i<36;i++)parts.push({
      x:Math.random()*canvas.width,y:Math.random()*canvas.height,
      size:4+Math.random()*10,vx:(Math.random()-0.5)*0.25,
      vy:-0.15-Math.random()*0.35,rot:Math.random()*Math.PI,
      vr:(Math.random()-0.5)*0.015,alpha:0.10+Math.random()*0.22
    });
    function loop(){
      requestAnimationFrame(loop);
      if(appState==='playing'||appState==='paused'||appState==='dead'){ctx.clearRect(0,0,canvas.width,canvas.height);return;}
      ctx.clearRect(0,0,canvas.width,canvas.height);
      for(var i=0;i<parts.length;i++){
        var p=parts[i];p.x+=p.vx;p.y+=p.vy;p.rot+=p.vr;
        if(p.y<-30){p.y=canvas.height+30;p.x=Math.random()*canvas.width;}
        if(p.x<-30)p.x=canvas.width+30;
        if(p.x>canvas.width+30)p.x=-30;
        ctx.save();ctx.translate(p.x,p.y);ctx.rotate(p.rot);
        ctx.fillStyle='rgba(61,82,31,'+p.alpha+')';
        ctx.fillRect(-p.size/2,-p.size/2,p.size,p.size);
        ctx.restore();
      }
    }
    loop();
  })();

  /* ═══════════════════════════════════════════════════
     网络
     ═══════════════════════════════════════════════════ */
  var net={
    connected:false,isHost:false,roomChannel:null,
    myPlayerId:null,remotePlayers:new Map(),announcedPlayers:new Set(),
    lastMoveSent:0,lastActiveUpdate:0,moveSendInterval:80,activeUpdateInterval:30000,
    connect:function(room,isHost){
      if(!supabaseReady){this.connected=false;addChat('⚠️ Supabase 未连接','error');return;}
      this.connected=true;this.isHost=!!isHost;
      this.myPlayerId='p_'+Date.now()+'_'+Math.random().toString(36).slice(2,6);
      var self=this;
      this.roomChannel=sbClient.channel('room-'+room.id,{config:{broadcast:{self:false}}});
      this.roomChannel.on('broadcast',{event:'move'},function(p){self.handleMove(p.payload);});
      this.roomChannel.on('broadcast',{event:'block'},function(p){var d=p.payload;setBlock(d.x,d.y,d.z,d.block);markDirty(d.x,d.z);});
      this.roomChannel.on('broadcast',{event:'chat'},function(p){var d=p.payload;addChat('<span class="sender">'+escHtml(d.from)+'</span> '+escHtml(d.text),'player');});
      this.roomChannel.on('broadcast',{event:'join'},function(p){
        var d=p.payload;
        if(d.id===self.myPlayerId)return;
        if(self.remotePlayers.has(d.id))return;
        if(self.announcedPlayers.has(d.id))return;
        self.announcedPlayers.add(d.id);
        addChat('<span class="sender">'+escHtml(d.name)+'</span> 加入了游戏','system');
        self.addRemote(d.id,d.name);updatePlayerList();
      });
      this.roomChannel.on('broadcast',{event:'leave'},function(p){
        var d=p.payload,rp=self.remotePlayers.get(d.id);
        if(rp){addChat(rp.name+' 离开了游戏','system');if(rp.mesh)scene.remove(rp.mesh);self.remotePlayers.delete(d.id);self.announcedPlayers.delete(d.id);updatePlayerList();}
      });
      this.roomChannel.on('broadcast',{event:'hostLeave'},function(p){
        if(p.payload.roomId===room.id){
          addChat('房主已关闭房间','error');
          setTimeout(function(){net.disconnect();isMultiplayer=false;currentRoom=null;clearAllChunks();setAppState('multiplayer');refreshRooms();},1500);
        }
      });
      this.roomChannel.subscribe(function(s){
        if(s==='SUBSCRIBED'){self.broadcast('join',{id:self.myPlayerId,name:myPlayerName});addChat('已连接到服务器 ✓','success');}
      });
      setInterval(function(){
        var now=Date.now();
        self.remotePlayers.forEach(function(rp,id){
          if(rp.lastSeen&&now-rp.lastSeen>15000){
            addChat(rp.name+' 超时离开','system');
            if(rp.mesh)scene.remove(rp.mesh);
            self.remotePlayers.delete(id);self.announcedPlayers.delete(id);
            updatePlayerList();
          }
        });
      },5000);
    },
    disconnect:function(){
      if(this.roomChannel){
        this.broadcast('leave',{id:this.myPlayerId});
        if(this.isHost&&currentRoom&&supabaseReady){
          this.broadcast('hostLeave',{roomId:currentRoom.id});
          var rid=currentRoom.id;
          setTimeout(function(){sbClient.from('rooms').delete().eq('id',rid).then(function(){});},200);
        }else if(currentRoom&&supabaseReady){
          var nc=Math.max(1,currentRoom.current_players-1);
          sbClient.from('rooms').update({current_players:nc}).eq('id',currentRoom.id).then(function(){});
        }
        try{sbClient.removeChannel(this.roomChannel);}catch(e){}
      }
      this.remotePlayers.forEach(function(rp){if(rp.mesh)scene.remove(rp.mesh);});
      this.remotePlayers.clear();this.announcedPlayers.clear();
      this.connected=false;$('playerList').innerHTML='';
    },
    broadcast:function(evt,pl){if(this.roomChannel)this.roomChannel.send({type:'broadcast',event:evt,payload:pl});},
    sendChat:function(t){this.broadcast('chat',{from:myPlayerName,text:t});},
    sendBlockChange:function(x,y,z,b){this.broadcast('block',{x:x,y:y,z:z,block:b});},
    tick:function(now){
      if(!this.connected)return;
      if(now-this.lastMoveSent>=this.moveSendInterval){
        this.lastMoveSent=now;
        this.broadcast('move',{id:this.myPlayerId,name:myPlayerName,
          x:player.pos.x,y:player.pos.y,z:player.pos.z,
          yaw:yaw,pitch:pitch});
      }
      if(now-this.lastActiveUpdate>=this.activeUpdateInterval){
        this.lastActiveUpdate=now;
        if(currentRoom&&supabaseReady)sbClient.from('rooms').update({last_active:Date.now()}).eq('id',currentRoom.id).then(function(){});
      }
      this.remotePlayers.forEach(function(rp){
        if(!rp.mesh||rp.tx===undefined)return;
        var px=rp.mesh.position.x,pz=rp.mesh.position.z;
        rp.mesh.position.x+=(rp.tx-rp.mesh.position.x)*0.2;
        rp.mesh.position.y+=(rp.ty-rp.mesh.position.y)*0.2;
        rp.mesh.position.z+=(rp.tz-rp.mesh.position.z)*0.2;
        if(rp.tyaw!==undefined){
          var dy=rp.tyaw-rp.mesh.rotation.y;
          while(dy>Math.PI)dy-=Math.PI*2;
          while(dy<-Math.PI)dy+=Math.PI*2;
          rp.mesh.rotation.y+=dy*0.2;
        }
        if(rp.head&&rp.tpitch!==undefined){
          var targetRotX = -rp.tpitch;
          var dp = targetRotX - rp.head.rotation.x;
          var newX = rp.head.rotation.x + dp * 0.2;
          var lim = Math.PI/2;
          if(newX > lim) newX = lim;
          if(newX < -lim) newX = -lim;
          rp.head.rotation.x = newX;
        }
        var dx=rp.mesh.position.x-px,dz=rp.mesh.position.z-pz;
        var dist=Math.hypot(dx,dz);
        if(dist>0.005)rp.walkPhase=(rp.walkPhase||0)+dist*8;
        var sw=Math.sin(rp.walkPhase||0)*0.7;
        if(rp.armL)rp.armL.rotation.x=sw;
        if(rp.armR)rp.armR.rotation.x=-sw;
        if(rp.legL)rp.legL.rotation.x=-sw;
        if(rp.legR)rp.legR.rotation.x=sw;
        if(dist<0.005){
          if(rp.armL)rp.armL.rotation.x*=0.9;
          if(rp.armR)rp.armR.rotation.x*=0.9;
          if(rp.legL)rp.legL.rotation.x*=0.9;
          if(rp.legR)rp.legR.rotation.x*=0.9;
        }
      });
    },
    handleMove:function(d){
      if(d.id===this.myPlayerId)return;
      var rp=this.remotePlayers.get(d.id);
      if(!rp){
        if(!this.announcedPlayers.has(d.id)){
          this.announcedPlayers.add(d.id);
          addChat('<span class="sender">'+escHtml(d.name||'玩家')+'</span> 加入了游戏','system');
        }
        this.addRemote(d.id,d.name||'玩家');
        rp=this.remotePlayers.get(d.id);updatePlayerList();
      }
      if(rp){
        rp.lastSeen=Date.now();
        rp.tx=d.x;rp.ty=d.y;rp.tz=d.z;
        rp.tyaw=d.yaw;
        rp.tpitch=d.pitch;
      }
    },
    addRemote:function(id,name){
      if(this.remotePlayers.has(id))return;
      var g=new THREE.Group();
      var P=1/16; /* 皮肤 1 像素 = 1/16 格 */

      /* 头 8×8×8，中心 y=1.75（腿 0.75 + 身 0.75 + 头半高 0.25） */
      var headGroup = new THREE.Group();
      headGroup.position.y = 1.75;
      g.add(headGroup);
      var head=new THREE.Mesh(new THREE.BoxGeometry(8*P,8*P,8*P),skinMats('head'));
      headGroup.add(head);

      /* 身体 8×12×4 */
      var torso=new THREE.Mesh(new THREE.BoxGeometry(8*P,12*P,4*P),skinMats('body'));
      torso.position.y=1.125;g.add(torso);

      /* 手臂 4×12×4，肩关节在 y=1.5、x=±0.375 */
      var aL=new THREE.Group();aL.position.set(-0.375,1.5,0);
      var aLm=new THREE.Mesh(new THREE.BoxGeometry(4*P,12*P,4*P),skinMats('lArm'));
      aLm.position.y=-6*P;aL.add(aLm);g.add(aL);
      var aR=new THREE.Group();aR.position.set(0.375,1.5,0);
      var aRm=new THREE.Mesh(new THREE.BoxGeometry(4*P,12*P,4*P),skinMats('rArm'));
      aRm.position.y=-6*P;aR.add(aRm);g.add(aR);

      /* 腿 4×12×4，髋关节在 y=0.75 */
      var lL=new THREE.Group();lL.position.set(-0.125,0.75,0);
      var lLm=new THREE.Mesh(new THREE.BoxGeometry(4*P,12*P,4*P),skinMats('lLeg'));
      lLm.position.y=-6*P;lL.add(lLm);g.add(lL);
      var lR=new THREE.Group();lR.position.set(0.125,0.75,0);
      var lRm=new THREE.Mesh(new THREE.BoxGeometry(4*P,12*P,4*P),skinMats('rLeg'));
      lRm.position.y=-6*P;lR.add(lRm);g.add(lR);

      var c=document.createElement('canvas');c.width=256;c.height=64;
      var ctx=c.getContext('2d');
      ctx.font='bold 32px "Microsoft YaHei",sans-serif';
      ctx.textAlign='center';ctx.textBaseline='middle';
      ctx.fillStyle='rgba(0,0,0,0.55)';ctx.fillRect(0,0,256,64);
      ctx.fillStyle='#fff';ctx.fillText(name,128,32);
      var tex=new THREE.CanvasTexture(c);tex.minFilter=THREE.LinearFilter;
      var sp=new THREE.Sprite(new THREE.SpriteMaterial({map:tex,depthTest:false}));
      sp.scale.set(1.8,0.45,1);sp.position.y=2.2;g.add(sp);

      scene.add(g);
      this.remotePlayers.set(id,{
        name:name,mesh:g,lastSeen:Date.now(),
        head: headGroup,
        armL:aL,armR:aR,legL:lL,legR:lR,
        walkPhase:0
      });
    }
  };

  /* 启动 */
  setGameMode('creative');
  spawnPlayer();
  updateCamera();updateHUD();updateHP();updateHunger();
  refreshWorlds();
  setAppState('mainMenu');
  requestAnimationFrame(loop);

  if(window.MCRuntimeInstall)MCRuntimeInstall({
    $:$,THREE:THREE,scene:scene,camera:camera,renderer:renderer,player:player,
    getBlock:getBlock,setBlock:setBlock,markDirty:markDirty,isSolid:isSolid,isWaterId:isWaterId,
    hasCollision:hasCollision,shapeAt:shapeAt,blockAABBs:blockAABBs,chunkData:chunkData,
    WORLD_MIN_Y:WORLD_MIN_Y,WORLD_MAX_Y:WORLD_MAX_Y,CHUNK_SIZE:CHUNK_SIZE,SEA_LEVEL:SEA_LEVEL,
    getMode:function(){return gameMode;},getDifficulty:function(){return difficulty;},
    getState:function(){return appState;},getWorld:function(){return currentWorld;},
    getTime:function(){return worldTime;},getYaw:function(){return yaw;},getPitch:function(){return pitch;},
    getLook:getLook,raycast:raycast,hotbar:function(){return hotbarSlots;},backpack:function(){return backpackSlots;},
    selected:function(){return selectedSlot;},getSelectedItemId:getSelectedItemId,
    addItem:addItem,newStack:newStack,copyStack:copyStack,updateHotbar:updateHotbarDisplay,
    itemName:itemName,itemEng:itemEng,findItem:findItemIdByName,findBlock:findBlockByEng,
    BLOCKS:BLOCKS,ITEMS:ITEMS,tileTexture:tileTexture,sfx:sfx,toast:toast,chat:addChat,
    updateHP:updateHP,updateHunger:updateHunger,updateXP:updateXP,drawArmor:drawArmorBar,
    onDeath:onDeath,armorPoints:armorPoints,animals:animals,removeAnimal:function(a){
      if(a.mesh){scene.remove(a.mesh);a.mesh.traverse(function(n){if(n.geometry)n.geometry.dispose();});}
      var i=animals.indexOf(a);if(i>=0)animals.splice(i,1);
    },
    toggleInventory:toggleInv,closeInventory:closeInv,isInventoryOpen:function(){return inventoryOpen;},
    isChatOpen:function(){return chatOpen;},isTouch:function(){return isTouchUI;},
    settings:settings,worlds:worlds,saveWorlds:saveWorlds,refreshWorlds:refreshWorlds,
    setState:setAppState,saveWorld:saveWorldNow,spawn:spawnPlayer,updateChunks:updateChunks,
    setLook:function(y,p){yaw=y;pitch=p;},getOpenDoors:function(){return openDoors;},
    setOpenDoors:function(v){openDoors=v;},worldSeed:function(){return WORLD_SEED;}
  });
  /* 调试与自动化回归出口，不含任何凭据 */
  window.HSMC={
    player:player,yaw:function(){return yaw;},pitch:function(){return pitch;},
    getBlock:getBlock,setBlock:setBlock,markDirty:markDirty,
    wirePower:wirePower,lampPowered:lampPowered,isRsSource:isRsSource,
    setMode:setGameMode,toggleInv:toggleInv,setHealth:function(h){player.health=h;updateHP();if(h<=0)onDeath();},
    setHunger:function(h){player.hunger=h;updateHunger();},
    tileOf:function(n){return TILE_OF[n];},lampOn:function(){return LAMP_ON_TILE;},
    atlas:function(){return atlasCanvas;},tilePixel:function(tile){
      var c=tile%ATLAS_COLS,r=Math.floor(tile/ATLAS_COLS);
      var d=atlasCtx.getImageData(c*TILE_PX+8,r*TILE_PX+8,1,1).data;
      return [d[0],d[1],d[2],d[3]];
    },
    setFly:function(v){flying=!!v;player.vel.y=0;},
    setLook:function(y,p2){yaw=y;pitch=p2;},
    addItem:addItem,openInv:openInv,closeInv:closeInv,
    makeIcon:makeIcon,invSlots:invSlots,invScale:function(){return INV_S;},
    backpack:function(){return backpackSlots;},hotbar:function(){return hotbarSlots;},
    offhand:function(){return offhandSlot;},
    cursorItem:function(){return cursorItem;},setCursorItem:function(v){cursorItem=v;refreshInvUI();},
    drawInv:drawInvScreen,
    camera:function(){return camera;},
    hand:function(){return {pivot:handPivot,arm:handArm,holder:handHolder,item:handItemMesh};},
    setHand:function(px,py,pz,dx,dy,dz){
      var p=new THREE.Vector3(px,py,pz),d=new THREE.Vector3(dx,dy,dz).normalize();
      handBasePos.x=p.x;handBasePos.y=p.y;handBasePos.z=p.z;
      handPivot.position.copy(p);
      handArm.position.copy(d).multiplyScalar(ARM_LEN/2);
      handArm.quaternion.setFromUnitVectors(new THREE.Vector3(0,1,0),d);
    },
    craftGrid:function(){return craftGrid;},craftResult:function(){return craftResult;},
    fillCraft:function(r){fillCraftFromRecipe(r);},
    recipes:function(){return RECIPES;},matchCraft:matchCraft,
    armor:function(){return armorSlots;},armorPoints:armorPoints,
    pistonId:function(){return [PISTON_ID,STICKY_ID,PISTON_HEAD_ID];},
    pistonSet:pistonSet,pistonState:pistonState,
    orientAt:orientAt,setOrient:setOrient,orientKind:orientKindOf,
    orientMap:function(){return bOrient;},placeOrient:placeOrient,
    serializeOrient:serializeOrient,expectOrient:ORIENT_DEFAULT,
    tickPiston:pistonTick,isStickyPiston:isStickyPiston,
    doorToggle:doorToggle,doorOpen:doorIsOpen,openDoors:openDoors,isDoor:isDoorBlock,
    state:function(){return appState;},setState:setAppState,
    debugSpots:function(){debugSpots();return {list:DEBUG_LIST,box:DEBUG_BOX};},
    shapeAt:shapeAt,blockAABBs:blockAABBs,hasCollision:hasCollision,
    shoot:function(kind,dir,power,dmg){shootProjectile(kind,dir,power,dmg);},
    animals:animals,
    held:function(){var it=hotbarSlots[selectedSlot];return it?{id:it.id,count:it.count,dur:it.dur}:null;}
  };
})();
