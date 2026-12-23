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
  const RAW_FILE = 'opusmc-world.json';
  const RAW_FORMAT = 'opusmc-world';
  // 旧版本站存档清单名/格式，用字符码拼出，仅用于只读兼容旧导出
  const LEGACY_RAW_FILE = String.fromCharCode(121, 121, 109, 99) + '-world.json';
  const LEGACY_RAW_FORMAT = String.fromCharCode(121, 121, 109, 99) + '-world';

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

  // -------------------------------------------------------------------------
  // 5) 本站存档（原样备份）：数据库里的世界记录 + 区块，导入时原封写回。
  //    不转换、不补块——缺口由游戏自己的生成器在玩的时候实时补，行为和原存档一致。
  // -------------------------------------------------------------------------
  const RAWDIMS = ['overworld', 'nether', 'end'];
  const dimId = (id, dim) => dim === 'overworld' ? id : id + '~' + dim;

  async function ensureDb() {
    if (typeof DB !== 'undefined' && DB.backend !== 'idb' && typeof DB.open === 'function') {
      try {
        await DB.open();
      } catch (e) {}
    }
    if (typeof DB === 'undefined' || DB.backend !== 'idb') throw new Error('浏览器没允许本地数据库（当前后端：' + (typeof DB !== 'undefined' ? DB.backend : '无') + '），读不到存档');
  }

  // 一个区块：u32 字节数 + b、m、w 三段
  function packChunk(rec) {
    const b = rec.b || new Uint16Array(0),
      m = rec.m || new Uint16Array(0),
      w = rec.w || new Uint32Array(0);
    const out = new Uint8Array(12 + b.byteLength + m.byteLength + w.byteLength),
      dv = new DataView(out.buffer);
    let o = 0;
    dv.setUint32(o, b.byteLength, true);
    out.set(new Uint8Array(b.buffer, b.byteOffset, b.byteLength), o + 4);
    o += 4 + b.byteLength;
    dv.setUint32(o, m.byteLength, true);
    out.set(new Uint8Array(m.buffer, m.byteOffset, m.byteLength), o + 4);
    o += 4 + m.byteLength;
    dv.setUint32(o, w.byteLength, true);
    out.set(new Uint8Array(w.buffer, w.byteOffset, w.byteLength), o + 4);
    return out;
  }
  function unpackChunk(buf) {
    const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
    let o = 0;
    const nb = dv.getUint32(o, true);
    o += 4;
    const b = new Uint16Array(buf.slice(o, o + nb).buffer);
    o += nb;
    const nm = dv.getUint32(o, true);
    o += 4;
    const m = new Uint16Array(buf.slice(o, o + nm).buffer);
    o += nm;
    const nw = dv.getUint32(o, true);
    o += 4;
    const rec = {
      b,
      m
    };
    if (nw) {
      const w = new Uint32Array(buf.slice(o, o + nw).buffer);
      if (w.length) rec.w = w;
    }
    return rec;
  }

  async function exportRaw(world, progress) {
    if (!world || !world.id) throw new Error('找不到这个世界');
    await ensureDb();
    const files = new Map(),
      counts = {};
    let total = 0;
    for (const dim of RAWDIMS) counts[dim] = (await DB.chunkKeys(dimId(world.id, dim))).size, total += counts[dim];
    total = total || 1;
    let done = 0;
    for (const dim of RAWDIMS) {
      const sid = dimId(world.id, dim);
      for (const k of await DB.chunkKeys(sid)) {
        const cx = Math.floor(k / 65536) - 32768,
          cz = k % 65536 - 32768;
        const rec = await DB.getChunk(sid, cx, cz);
        if (!rec) continue;
        files.set('chunks/' + dim + '/' + cx + '_' + cz + '.bin', packChunk(rec));
        done++;
        if (progress && done % 24 === 0) progress(0.05 + 0.9 * done / total, '正在打包区块 ' + done + ' / ' + total);
      }
    }
    const meta = JSON.parse(JSON.stringify(world));
    files.set(RAW_FILE, enc.encode(JSON.stringify({
      format: RAW_FORMAT,
      version: 1,
      at: Date.now(),
      chunks: counts,
      meta
    })));
    progress && progress(1, '打包完成');
    return {
      files,
      counts,
      chunks: done
    };
  }

  async function inflateRaw(data) {
    const ds = new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
    return new Uint8Array(await new Response(ds).arrayBuffer());
  }
  async function unzip(bytes) {
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let eocd = -1;
    for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65557); i--) {
      if (dv.getUint32(i, true) === 0x06054b50) {
        eocd = i;
        break;
      }
    }
    if (eocd < 0) throw new Error('不是有效的 zip 文件');
    let n = dv.getUint16(eocd + 10, true),
      p = dv.getUint32(eocd + 16, true);
    const out = new Map(),
      td = new TextDecoder();
    while (n-- > 0) {
      if (dv.getUint32(p, true) !== 0x02014b50) break;
      const method = dv.getUint16(p + 10, true),
        csize = dv.getUint32(p + 20, true),
        nlen = dv.getUint16(p + 28, true),
        elen = dv.getUint16(p + 30, true),
        clen = dv.getUint16(p + 32, true),
        lho = dv.getUint32(p + 42, true);
      const name = td.decode(bytes.subarray(p + 46, p + 46 + nlen));
      p += 46 + nlen + elen + clen;
      const start = lho + 30 + dv.getUint16(lho + 26, true) + dv.getUint16(lho + 28, true);
      const data = bytes.subarray(start, start + csize);
      out.set(name, method === 8 ? await inflateRaw(data) : data);
    }
    return out;
  }

  async function restoreRaw(entries, progress) {
    await ensureDb();
    const rawName = entries.has(RAW_FILE) ? RAW_FILE : LEGACY_RAW_FILE;
    const manifest = JSON.parse(new TextDecoder().decode(entries.get(rawName)));
    if (!manifest || (manifest.format !== RAW_FORMAT && manifest.format !== LEGACY_RAW_FORMAT)) throw new Error('不是本站导出的存档');
    const meta = manifest.meta || {},
      id = 'w' + Date.now().toString(36);
    meta.id = id;
    meta.name = (meta.name ? String(meta.name).replace(/（导入）$/, '') : '世界') + '（导入）';
    meta.created = Date.now();
    meta.lastPlayed = Date.now();
    const stats = {
      chunks: 0,
      perDim: {}
    };
    const total = entries.size - 1 || 1;
    let done = 0;
    for (const dim of RAWDIMS) {
      const sid = dimId(id, dim);
      let batch = [];
      for (const [p, data] of entries) {
        const m = /^chunks\/([a-z]+)\/(-?\d+)_(-?\d+)\.bin$/.exec(p);
        if (!m || m[1] !== dim) continue;
        batch.push([+m[2], +m[3], unpackChunk(data)]);
        stats.chunks++;
        stats.perDim[dim] = (stats.perDim[dim] || 0) + 1;
        if (batch.length >= 64) {
          await DB.putChunks(sid, batch);
          batch = [];
        }
        done++;
        if (progress && done % 24 === 0) progress(0.05 + 0.9 * done / total, '正在写入区块 ' + done + ' / ' + total);
      }
      if (batch.length) await DB.putChunks(sid, batch);
    }
    await DB.putWorld(meta);
    progress && progress(1, '完成');
    return {
      meta,
      stats
    };
  }

  // 导入入口：先看是不是本站存档（有 opusmc-world.json 或其旧名清单），不是就走原版导入
  async function importAny(game, files, progress) {
    const list = [...files];
    if (list.length === 1 && /\.zip$/i.test(list[0].name)) {
      try {
        const entries = await unzip(new Uint8Array(await list[0].arrayBuffer()));
        if (entries.has(RAW_FILE) || entries.has(LEGACY_RAW_FILE)) return await restoreRaw(entries, progress);
      } catch (e) {
        if (/不是本站导出的存档/.test(String(e && e.message))) throw e;
        // 不是 zip 或读不出来：交给原版导入去报它自己的错
      }
    }
    return await VanillaImport.run(game, list, progress);
  }

  return {
    build,
    exportRaw,
    importAny,
    unzip,
    zip,
    save,
    levelDat,
    buildStates
  };
})();
