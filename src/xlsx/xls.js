/**
 * 精简 .xls（BIFF8 / OLE2 复合文档）解析器 —— 零依赖。
 *
 * 支持：
 *  - OLE2 容器（FAT / MiniFAT / DIFAT / 目录）
 *  - BIFF8 记录流，SST 共享字符串（含跨 CONTINUE 记录的长字符串）
 *  - 常用单元格记录：LABELSST / LABEL / NUMBER / RK / MULRK / BOOLERR / FORMULA+STRING
 *  - 多工作表（BOUNDSHEET），按行/列还原为二维数组
 *
 * 不支持的（够用即可）：加密、BIFF5 及更早、图表/宏表、日期格式智能识别（按数值返回）。
 */

const OLE_SIGNATURE = 0xe011cfd0; // 字节序列 D0 CF 11 E0，按小端读取

export function isXls(buffer) {
  return Buffer.isBuffer(buffer) && buffer.length > 8 && buffer.readUInt32LE(0) === OLE_SIGNATURE;
}

// ============================ OLE2 容器 ============================

function parseOle(buf) {
  const sectorSize = 1 << buf.readUInt16LE(0x1E);
  const miniSectorSize = 1 << buf.readUInt16LE(0x20);
  const firstDirSector = buf.readUInt32LE(0x30);
  const miniCutoff = buf.readUInt32LE(0x38);
  const firstMiniFatSector = buf.readUInt32LE(0x3C);
  const firstDifatSector = buf.readUInt32LE(0x44);

  const sectorOffset = sector => (sector + 1) * sectorSize;

  // DIFAT：FAT 扇区索引
  const difat = [];
  for (let i = 0; i < 109; i += 1) {
    const sector = buf.readUInt32LE(0x4C + i * 4);
    if (sector === 0xFFFFFFFF) break;
    difat.push(sector);
  }
  let difatSector = firstDifatSector;
  let guard = 0;
  while (difatSector !== 0xFFFFFFFE && difatSector !== 0xFFFFFFFF && guard < 100000) {
    const base = sectorOffset(difatSector);
    const count = sectorSize / 4 - 1;
    for (let i = 0; i < count; i += 1) {
      const sector = buf.readUInt32LE(base + i * 4);
      if (sector === 0xFFFFFFFF) break;
      difat.push(sector);
    }
    difatSector = buf.readUInt32LE(base + count * 4);
    guard += 1;
  }

  // FAT
  const fat = [];
  for (const sector of difat) {
    const base = sectorOffset(sector);
    for (let i = 0; i < sectorSize / 4; i += 1) {
      fat.push(buf.readUInt32LE(base + i * 4));
    }
  }

  const readChain = (start, limit = Infinity) => {
    const chunks = [];
    let sector = start;
    let size = 0;
    let g = 0;
    while (sector !== 0xFFFFFFFE && sector !== 0xFFFFFFFF && size < limit && g < 1e6) {
      const base = sectorOffset(sector);
      const chunk = buf.subarray(base, base + sectorSize);
      chunks.push(chunk);
      size += chunk.length;
      sector = fat[sector];
      g += 1;
    }
    const all = Buffer.concat(chunks);
    return Number.isFinite(limit) ? all.subarray(0, limit) : all;
  };

  // 目录项
  const dirData = readChain(firstDirSector);
  const entries = [];
  for (let off = 0; off + 128 <= dirData.length; off += 128) {
    const nameLen = dirData.readUInt16LE(off + 64);
    if (!nameLen) continue;
    entries.push({
      name: dirData.subarray(off, off + Math.max(0, nameLen - 2)).toString('utf16le'),
      type: dirData.readUInt8(off + 66),
      startSector: dirData.readUInt32LE(off + 116),
      size: dirData.readUInt32LE(off + 120)
    });
  }

  // MiniFAT
  const miniFatData = readChain(firstMiniFatSector);
  const miniFat = [];
  for (let i = 0; i * 4 < miniFatData.length; i += 1) {
    miniFat.push(miniFatData.readUInt32LE(i * 4));
  }

  const root = entries.find(entry => entry.type === 5);
  const miniStream = root ? readChain(root.startSector, root.size) : Buffer.alloc(0);

  const readEntry = entry => {
    if (entry.size < miniCutoff) {
      const chunks = [];
      let sector = entry.startSector;
      let remaining = entry.size;
      let g = 0;
      while (sector !== 0xFFFFFFFE && sector !== 0xFFFFFFFF && remaining > 0 && g < 1e6) {
        const base = sector * miniSectorSize;
        const take = Math.min(miniSectorSize, remaining);
        chunks.push(miniStream.subarray(base, base + take));
        remaining -= take;
        sector = miniFat[sector];
        g += 1;
      }
      return Buffer.concat(chunks);
    }
    return readChain(entry.startSector, entry.size);
  };

  return { entries, readEntry };
}

// ============================ BIFF8 记录 ============================

function readRecords(stream) {
  const records = [];
  let pos = 0;
  while (pos + 4 <= stream.length) {
    const type = stream.readUInt16LE(pos);
    const len = stream.readUInt16LE(pos + 2);
    if (pos + 4 + len > stream.length) break;
    records.push({ type, data: stream.subarray(pos + 4, pos + 4 + len) });
    pos += 4 + len;
  }
  return records;
}

/** 解析 SST（共享字符串表），处理跨 CONTINUE 记录的长字符串 */
export function parseSst(records, startIndex) {
  const strings = [];
  let recIndex = startIndex;
  let data = records[recIndex].data;
  let pos = 8; // 跳过 cstTotal / cstUnique
  const unique = data.readUInt32LE(4);

  const nextContinue = () => {
    recIndex += 1;
    if (recIndex >= records.length || records[recIndex].type !== 0x003C) return false;
    data = records[recIndex].data;
    pos = 0;
    return true;
  };

  const ensure = bytes => {
    while (pos + bytes > data.length) {
      if (!nextContinue()) return false;
    }
    return true;
  };

  for (let i = 0; i < unique; i += 1) {
    if (!ensure(3)) break;
    const cch = data.readUInt16LE(pos);
    const flags = data.readUInt8(pos + 2);
    pos += 3;

    let highByte = (flags & 0x01) !== 0;
    const richCount = (flags & 0x08) !== 0 ? 2 : 0;
    const extSize = (flags & 0x04) !== 0 ? 4 : 0;

    let runs = 0;
    let extBytes = 0;
    if (richCount) {
      if (!ensure(richCount)) break;
      runs = data.readUInt16LE(pos);
      pos += richCount;
    }
    if (extSize) {
      if (!ensure(extSize)) break;
      extBytes = data.readUInt32LE(pos);
      pos += extSize;
    }

    // 字符数据（可能跨 CONTINUE，跨段时新段首字节是编码标志）
    let text = '';
    let remaining = cch;
    while (remaining > 0) {
      if (pos >= data.length) {
        if (!nextContinue()) break;
        // CONTINUE 段首字节：新的高字节标志
        highByte = (data.readUInt8(0) & 0x01) === 1;
        pos = 1;
        continue;
      }
      const charSize = highByte ? 2 : 1;
      const available = Math.floor((data.length - pos) / charSize);
      const take = Math.min(remaining, available);
      if (take <= 0) {
        if (!nextContinue()) break;
        highByte = (data.readUInt8(0) & 0x01) === 1;
        pos = 1;
        continue;
      }
      const slice = data.subarray(pos, pos + take * charSize);
      text += highByte ? slice.toString('utf16le') : slice.toString('latin1');
      pos += take * charSize;
      remaining -= take;
    }

    // 跳过 rich text / phonetic 扩展（同样可能跨段）
    let skip = runs * 4 + extBytes;
    while (skip > 0) {
      if (pos >= data.length) {
        if (!nextContinue()) break;
        pos = 0;
      }
      const take = Math.min(skip, data.length - pos);
      pos += take;
      skip -= take;
    }

    strings.push(text);
  }

  return strings;
}

/** 解析内联的 XLUnicodeString（LABEL / STRING 记录用），单记录内不跨段 */
function readUnicodeString(data, pos) {
  const cch = data.readUInt16LE(pos);
  const flags = data.readUInt8(pos + 2);
  const highByte = (flags & 0x01) !== 0;
  const richCount = (flags & 0x08) !== 0 ? 2 : 0;
  const extSize = (flags & 0x04) !== 0 ? 4 : 0;
  let cursor = pos + 3;
  let runs = 0;
  let extBytes = 0;
  if (richCount) { runs = data.readUInt16LE(cursor); cursor += richCount; }
  if (extSize) { extBytes = data.readUInt32LE(cursor); cursor += extSize; }
  const bytes = data.subarray(cursor, cursor + cch * (highByte ? 2 : 1));
  const value = highByte ? bytes.toString('utf16le') : bytes.toString('latin1');
  return { value, end: cursor + cch * (highByte ? 2 : 1) + runs * 4 + extBytes };
}

function decodeRk(rk) {
  const isInt = (rk & 0x02) !== 0;
  const dividedBy100 = (rk & 0x01) !== 0;
  let value;
  if (isInt) {
    value = rk >> 2;
  } else {
    const tmp = Buffer.alloc(8);
    tmp.writeUInt32LE((rk & 0xFFFFFFFC) >>> 0, 4);
    value = tmp.readDoubleLE(0);
  }
  return dividedBy100 ? value / 100 : value;
}

function formatCellValue(value) {
  if (value === null || value === undefined) return '';
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return '';
    return Number.isInteger(value) ? String(value) : String(Number(value.toFixed(6)));
  }
  return String(value);
}

/** 解析单个工作表 substream 的单元格 */
function parseSheetCells(records, sst) {
  const cells = new Map(); // row -> Map(col -> value)
  let maxRow = -1;
  let maxCol = -1;

  const put = (row, col, value) => {
    if (value === '' || value === null || value === undefined) return;
    if (!cells.has(row)) cells.set(row, new Map());
    cells.get(row).set(col, value);
    if (row > maxRow) maxRow = row;
    if (col > maxCol) maxCol = col;
  };

  for (let i = 0; i < records.length; i += 1) {
    const { type, data } = records[i];
    try {
      if (type === 0x00FD && data.length >= 10) {          // LABELSST
        const row = data.readUInt16LE(0);
        const col = data.readUInt16LE(2);
        const isst = data.readUInt32LE(6);
        put(row, col, sst[isst] ?? '');
      } else if (type === 0x0204 && data.length >= 8) {    // LABEL
        const row = data.readUInt16LE(0);
        const col = data.readUInt16LE(2);
        put(row, col, readUnicodeString(data, 6).value);
      } else if (type === 0x0203 && data.length >= 14) {   // NUMBER
        const row = data.readUInt16LE(0);
        const col = data.readUInt16LE(2);
        put(row, col, formatCellValue(data.readDoubleLE(6)));
      } else if (type === 0x027E && data.length >= 10) {   // RK
        const row = data.readUInt16LE(0);
        const col = data.readUInt16LE(2);
        put(row, col, formatCellValue(decodeRk(data.readInt32LE(6))));
      } else if (type === 0x00BD && data.length >= 6) {    // MULRK
        const row = data.readUInt16LE(0);
        const firstCol = data.readUInt16LE(2);
        const count = Math.floor((data.length - 6) / 6);
        for (let k = 0; k < count; k += 1) {
          const rk = data.readInt32LE(4 + k * 6 + 2);
          put(row, firstCol + k, formatCellValue(decodeRk(rk)));
        }
      } else if (type === 0x0205 && data.length >= 8) {    // BOOLERR
        const row = data.readUInt16LE(0);
        const col = data.readUInt16LE(2);
        const isError = data.readUInt8(6) === 1;
        put(row, col, isError ? '' : (data.readUInt8(7) ? 'TRUE' : 'FALSE'));
      } else if (type === 0x0006 && data.length >= 20) {   // FORMULA（字符串结果在后面的 STRING 记录）
        const row = data.readUInt16LE(0);
        const col = data.readUInt16LE(2);
        const result = data.subarray(6, 14);
        const isString = result[6] === 0xFF && result[7] === 0xFF;
        if (!isString) {
          put(row, col, formatCellValue(result.readDoubleLE(0)));
        } else if (records[i + 1]?.type === 0x0207) {       // 紧随的 STRING 记录
          put(row, col, readUnicodeString(records[i + 1].data, 0).value);
          i += 1;
        }
      }
    } catch {
      // 单条记录异常不影响整体
    }
  }

  if (maxRow < 0) return [];
  const rows = [];
  for (let r = 0; r <= maxRow; r += 1) {
    const row = [];
    for (let c = 0; c <= maxCol; c += 1) {
      row.push(cells.get(r)?.get(c) ?? '');
    }
    rows.push(row);
  }
  return rows;
}

// ============================ 对外接口 ============================

// BOUNDSHEET 结构：lbPlyPos(4) + grbit(2) + cch(1) + grbit 编码(1) + 名称
const BOUNDSHEET_SHEET_OFFSET = 6;

/** 解析 .xls，返回 [{ name, rows }]（rows 为二维数组） */
export function parseXlsWorkbook(buffer) {
  if (!isXls(buffer)) throw new Error('不是有效的 .xls 文件（缺少 OLE2 签名）');
  const { entries, readEntry } = parseOle(buffer);
  const workbookEntry = entries.find(entry => entry.name === 'Workbook')
    || entries.find(entry => entry.name === 'Book');
  if (!workbookEntry) throw new Error('.xls 中未找到 Workbook 流');

  const stream = readEntry(workbookEntry);
  const records = readRecords(stream);

  // SST
  let sstIndex = records.findIndex(record => record.type === 0x00FC);
  const sst = sstIndex >= 0 ? parseSst(records, sstIndex) : [];

  // 工作表清单（BOUNDSHEET：4 字节流位置 + 1 字节隐藏位 + 1 字节 cch + 1 字节编码标志 + 名称）
  const sheets = [];
  for (const record of records) {
    if (record.type !== 0x0085) continue;
    const position = record.data.readUInt32LE(0);
    const cch = record.data.readUInt8(BOUNDSHEET_SHEET_OFFSET);
    const flags = record.data.readUInt8(BOUNDSHEET_SHEET_OFFSET + 1);
    const nameBytes = record.data.subarray(BOUNDSHEET_SHEET_OFFSET + 2);
    const highByte = (flags & 0x01) !== 0;
    const name = (highByte
      ? nameBytes.subarray(0, cch * 2).toString('utf16le')
      : nameBytes.subarray(0, cch).toString('latin1')) || `Sheet${sheets.length + 1}`;
    sheets.push({ name, position });
  }
  if (!sheets.length) throw new Error('.xls 中未找到工作表');

  // 按流位置切分各工作表 substream，逐个解析
  const positions = sheets.map(sheet => sheet.position).filter(p => p > 0 && p < stream.length).sort((a, b) => a - b);
  return sheets.map(sheet => {
    if (!sheet.position || sheet.position >= stream.length) {
      return { name: sheet.name, rows: [] };
    }
    const next = positions.find(pos => pos > sheet.position);
    const end = next || stream.length;
    const subRecords = readRecords(stream.subarray(sheet.position, end));
    return { name: sheet.name, rows: parseSheetCells(subRecords, sst) };
  });
}
