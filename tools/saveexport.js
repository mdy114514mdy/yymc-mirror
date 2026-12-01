/* ==== js/saveexport.js ==== */
'use strict';

// ---------------------------------------------------------------------------
// 存档导出：把一个存档变成原版 26.2 的世界文件夹，打包成 .zip 交给浏览器下载。
//
// 区块 → region、方块实体、实体、玩家的转换由 export.js 的 RoomExport 完成（开房间用的就是它）。
// 这个模块只补它缺的三件东西：
//   1) VSTATES —— 单文件版没有随包发 js/vstates_data.js，而转换要靠它把 [id, meta] 反查成原版方块状态。
//      这里用游戏自己的正向映射（vanillaState(BLOCKS[id], meta)）现场重建这张表：
//      扫一遍所有方块 × 16 个 meta，记下每个名字出现过的属性取值。约 0.3 秒，顺带把「开房间」也修好了。
//   2) level.dat —— 原版世界必须有它。只有 region 和 player.dat 的包，电脑版打不开，
//      本游戏的「导入原版存档」也认不出来（anvil.js 靠 level.dat 找世界根目录和种子）。
//   3) zip —— 区段文件本身已经是 zlib，直接用 store（不压缩）打包，几十毫秒。
//
// 回灌：导出的 .zip 丢进「导入原版存档（.zip）」，走 anvil.js 那条老路即可。
// ---------------------------------------------------------------------------
const SaveExport = (() => {
  const DATA_VERSION = 4903; // 26.2
  const enc = new TextEncoder();

  // -------------------------------------------------------------------------
  // 1) 重建 VSTATES（RoomExport 需要的反向表：原版方块名 -> [属性, 默认值下标]）
  // -------------------------------------------------------------------------
  // 这个游戏里不是原版方块名的 key：烧着的熔炉在原版是 furnace[lit=true]
  const PSEUDO = {
    lit_furnace: 'furnace'
  };

  function buildStates() {
    if (self.VSTATES) return;
    const V = Object.create(null);
    const props = new Map(); // name -> Map(prop -> Set(values))
    for (let id = 1; id < BLOCKS.length; id++) {
      const b = BLOCKS[id];
      if (!b) continue;
      for (let m = 0; m < 16; m++) {
        let st = null;
        try {
          st = vanillaState(b, m, null);
        } catch (e) {
          continue;
        }
        if (!st || !st.key) continue;
        const name = PSEUDO[st.key] || st.key;
        let set = props.get(name);
        if (!set) props.set(name, set = new Map());
        const p = {
          ...(st.p || {})
        };
        if (PSEUDO[st.key]) p.lit = 'true';
        for (const k of Object.keys(p)) {
          let vs = set.get(k);
          if (!vs) set.set(k, vs = new Set());
          vs.add(String(p[k]));
        }
      }
    }
    for (const [name, set] of props) {
      const keys = [...set.keys()];
      if (!keys.length) {
        V[name] = 0; // 没有属性：就是这一个状态（statesOf 的特例）
        continue;
      }
      V[name] = [keys.map(k => [k, [...set.get(k)]]), keys.map(() => 0)];
    }
    self.VSTATES = V;
  }

  // -------------------------------------------------------------------------
  // 2) level.dat
  // -------------------------------------------------------------------------
  // 26.x 的维度表（generator 里不带 seed，种子在 data.seed；照原版存档抄的结构）
  const dims = () => ({
    'minecraft:overworld': {
      type: 'minecraft:overworld',
      generator: {
        type: 'minecraft:noise',
        settings: 'minecraft:overworld',
        biome_source: {
          type: 'minecraft:multi_noise',
          preset: 'minecraft:overworld'
        }
      }
    },
    'minecraft:the_nether': {
      type: 'minecraft:the_nether',
      generator: {
        type: 'minecraft:noise',
        settings: 'minecraft:nether',
        biome_source: {
          type: 'minecraft:multi_noise',
          preset: 'minecraft:nether'
        }
      }
    },
    'minecraft:the_end': {
      type: 'minecraft:the_end',
      generator: {
        type: 'minecraft:noise',
        settings: 'minecraft:end',
        biome_source: {
          type: 'minecraft:the_end'
        }
      }
    }
  });
  const seedOf = meta => typeof meta.seed === 'bigint' ? meta.seed : BigInt(Math.trunc(meta.seed || 0));

  // 26.x 把世界生成设置从 level.dat 搬到了 data/minecraft/world_gen_settings.dat。
  // 没有这个文件，原版客户端/服务端直接 "Overworld settings missing"，开不了世界。
  async function worldGenSettings(meta) {
    return NBT.deflate(NBT.write({
      DataVersion: DATA_VERSION,
      data: {
        seed: seedOf(meta),
        generate_structures: NBT.byte(1),
        bonus_chest: NBT.byte(meta.bonus ? 1 : 0),
        dimensions: dims()
      }
    }), 'gzip');
  }

  // level.dat：字段与原版 26.2 存档一一对应（Version / spawn / difficulty_settings / singleplayer_uuid）
  async function levelDat(meta, info, uuid) {
    const sp = (info.spawn || [0, 64, 0]).map(Math.floor);
    const t = Math.max(0, Math.floor(meta.time || 0));
    const diff = ['peaceful', 'easy', 'normal', 'hard'][Math.max(0, Math.min(3, meta.difficulty | 0))];
    const data = {
      DataVersion: DATA_VERSION,
      version: 19133,
      LevelName: String(meta.name || 'world').slice(0, 64),
      GameType: meta.mode === 'creative' ? 1 : 0,
      Time: BigInt(t),
      LastPlayed: BigInt(Date.now()),
      initialized: NBT.byte(1),
      allowCommands: NBT.byte(1),
      WasModded: NBT.byte(0),
      singleplayer_uuid: uuid,
      ServerBrands: ['vanilla'],
      DataPacks: {
        Enabled: ['vanilla']
      },
      Version: {
        Id: DATA_VERSION,
        Name: '26.2',
        Series: 'main',
        Snapshot: NBT.byte(0)
      },
      difficulty_settings: {
        difficulty: diff,
        hardcore: NBT.byte(meta.hardcore ? 1 : 0),
        locked: NBT.byte(0)
      },
      spawn: {
        dimension: 'minecraft:overworld',
        pos: Int32Array.from(sp),
        yaw: NBT.float(0),
        pitch: NBT.float(0)
      }
    };
    return NBT.deflate(NBT.write({
      Data: data
    }), 'gzip');
  }

  // 玩家文件：26.x 放 players/data/<uuid>.dat，root 直接是玩家标签（没有 Data 包装）
  const uuidHex = uuid => [...uuid].map(x => (x >>> 0).toString(16).padStart(8, '0')).join('');
  const playerPath = uuid => {
    const h = uuidHex(uuid);
    return 'players/data/' + h.slice(0, 8) + '-' + h.slice(8, 12) + '-' + h.slice(12, 16) + '-' + h.slice(16, 20) + '-' + h.slice(20) + '.dat';
  };
  // 把 UUID / DataVersion 写进玩家标签（文件里没有的话客户端认不出来是谁）
  async function stampPlayer(bytes, uuid) {
    const obj = NBT.parse(await NBT.inflate(bytes, 'gzip'));
    obj.UUID = uuid;
    obj.DataVersion = DATA_VERSION;
    return NBT.deflate(NBT.write(obj), 'gzip');
  }

  // -------------------------------------------------------------------------
  // 3) zip（store，不压缩）
  // -------------------------------------------------------------------------
  let CRC = null;
  function crc32(u8) {
    if (!CRC) {
      CRC = new Int32Array(256);
      for (let n = 0; n < 256; n++) {
        let c = n;
        for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ c >>> 1 : c >>> 1;
        CRC[n] = c;
      }
    }
    let c = -1;
    for (let i = 0; i < u8.length; i++) c = CRC[(c ^ u8[i]) & 0xFF] ^ c >>> 8;
    return (c ^ -1) >>> 0;
  }
  function dosTime(d) {
    return {
      t: d.getHours() << 11 | d.getMinutes() << 5 | d.getSeconds() >> 1,
      d: (d.getFullYear() - 1980) << 9 | d.getMonth() + 1 << 5 | d.getDate()
    };
  }
  // files: Map(路径 -> Uint8Array)
  function zip(files) {
    const list = [];
    let size = 0,
      cd = 0;
    for (const [path, data] of files) {
      const name = enc.encode(path);
      list.push({
        name,
        data
      });
      size += 30 + name.length + data.length;
      cd += 46 + name.length;
    }
    const out = new Uint8Array(size + cd + 22),
      dv = new DataView(out.buffer),
      when = dosTime(new Date());
    let o = 0;
    const at = [];
    for (const e of list) {
      at.push(o);
      dv.setUint32(o, 0x04034b50, true);
      dv.setUint16(o + 4, 20, true);
      dv.setUint16(o + 6, 0x0800, true); // UTF-8 文件名
      dv.setUint16(o + 8, 0, true); // store
      dv.setUint16(o + 10, when.t, true);
      dv.setUint16(o + 12, when.d, true);
      dv.setUint32(o + 14, crc32(e.data), true);
      dv.setUint32(o + 18, e.data.length, true);
      dv.setUint32(o + 22, e.data.length, true);
      dv.setUint16(o + 26, e.name.length, true);
      dv.setUint16(o + 28, 0, true);
      out.set(e.name, o + 30);
      out.set(e.data, o + 30 + e.name.length);
      o += 30 + e.name.length + e.data.length;
    }
    const cdAt = o;
    for (let i = 0; i < list.length; i++) {
      const e = list[i];
      dv.setUint32(o, 0x02014b50, true);
      dv.setUint16(o + 4, 20, true);
      dv.setUint16(o + 6, 20, true);
      dv.setUint16(o + 8, 0x0800, true);
      dv.setUint16(o + 10, 0, true);
      dv.setUint16(o + 12, when.t, true);
      dv.setUint16(o + 14, when.d, true);
      dv.setUint32(o + 16, crc32(e.data), true);
      dv.setUint32(o + 20, e.data.length, true);
      dv.setUint32(o + 24, e.data.length, true);
      dv.setUint16(o + 28, e.name.length, true);
      dv.setUint32(o + 42, at[i], true);
      out.set(e.name, o + 46);
      o += 46 + e.name.length;
    }
    dv.setUint32(o, 0x06054b50, true);
    dv.setUint16(o + 8, list.length, true);
    dv.setUint16(o + 10, list.length, true);
    dv.setUint32(o + 12, o - cdAt, true);
    dv.setUint32(o + 16, cdAt, true);
    return out;
  }

  // 交给浏览器（手机上会走「存储到文件」）
  function save(bytes, name) {
    const blob = new Blob([bytes], {
      type: 'application/zip'
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = String(name || 'world').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').slice(0, 80) + '.zip';
    a.rel = 'noopener';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => {
      try {
        URL.revokeObjectURL(url);
      } catch (e) {}
    }, 60000);
    return blob;
  }

  // -------------------------------------------------------------------------
  // 4) 整包
  // -------------------------------------------------------------------------
  // progress(fraction, text)；返回 {files, info, stats, bytes}
  async function build(world, progress) {
    if (!world || !world.id) throw new Error('找不到这个世界');
    if (world.gen !== 2) throw new Error('老版地形（gen 1）的存档不能导出成原版世界');
    if (world.flat) throw new Error('超平坦存档暂时不能导出');
    // 标题界面进得太快时数据库还停在 memory（open() 是异步的）：这里补一次，已经连上就直接返回
    if (typeof DB !== 'undefined' && DB.backend !== 'idb' && typeof DB.open === 'function') {
      try {
        await DB.open();
      } catch (e) {}
    }
    if (typeof DB === 'undefined' || DB.backend !== 'idb') throw new Error('浏览器没允许本地数据库（当前后端：' + (typeof DB !== 'undefined' ? DB.backend : '无') + '），读不到区块数据');
    progress && progress(0.01, '准备方块数据…');
    buildStates();
    const res = await RoomExport.build(world, progress);
    res.files.delete('world.json'); // 房间服务用的标记，原版世界不认识
    const uuid = new Int32Array(4);
    crypto.getRandomValues(uuid);
    res.files.set('level.dat', await levelDat(world, res.info, uuid));
    // 世界生成设置写两份：原版 26.x 从 world/data 读，本游戏的导入（anvil.js）从维度目录读
    const wgs = await worldGenSettings(world);
    res.files.set('data/minecraft/world_gen_settings.dat', wgs);
    res.files.set('dimensions/minecraft/overworld/data/minecraft/world_gen_settings.dat', wgs);
    // 玩家：26.x 的 players/data/<uuid>.dat，另外留一份老的根目录 player.dat（老版本/工具认它）
    const pl = res.files.get('player.dat');
    if (pl) {
      const stamped = await stampPlayer(pl, uuid);
      res.files.set(playerPath(uuid), stamped);
      res.files.set('player.dat', stamped);
    }
    progress && progress(1, '打包中…');
    return res;
  }

  return {
    build,
    zip,
    save,
    levelDat,
    buildStates
  };
})();
