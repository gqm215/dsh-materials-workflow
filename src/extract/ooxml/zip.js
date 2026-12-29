/**
 * Minimal deterministic ZIP reader for OOXML packages (PR-08, spec §9.2.2).
 *
 * Only Node built-ins (`node:zlib`). Supports stored (0) and deflate (8)
 * entries, rejects encrypted archives, multi-disk / ZIP64 archives,
 * unsafe entry names, CRC mismatches and zip bombs (size / ratio limits).
 *
 * The reader never writes to disk and never follows entry paths; callers get
 * a Map of validated in-memory entries. All limits are configurable for tests.
 */

import { inflateRawSync } from 'node:zlib';

export const ZIP_LIMITS = Object.freeze({
  /** Maximum number of central-directory entries (OOXML packages are small). */
  maxEntries: 4096,
  /** Maximum uncompressed size of a single entry (100 MiB). */
  maxEntryBytes: 100 * 1024 * 1024,
  /** Maximum total uncompressed size across all entries (200 MiB). */
  maxTotalBytes: 200 * 1024 * 1024,
  /** Entries larger than this must not exceed `maxCompressionRatio`. */
  ratioFloorBytes: 64 * 1024,
  /** Maximum uncompressed/compressed ratio for large entries. */
  maxCompressionRatio: 250,
  /** Maximum comment length scanned for the EOCD record. */
  maxCommentBytes: 0xffff,
});

const SIG_LOCAL = 0x04034b50;
const SIG_CENTRAL = 0x02014b50;
const SIG_EOCD = 0x06054b50;

export const ZIP_ERROR_CODES = Object.freeze({
  NOT_A_ZIP: 'NOT_A_ZIP',
  INVALID_ZIP: 'INVALID_ZIP',
  ENCRYPTED: 'ENCRYPTED',
  UNSUPPORTED_COMPRESSION: 'UNSUPPORTED_COMPRESSION',
  UNSUPPORTED_ZIP64: 'UNSUPPORTED_ZIP64',
  UNSAFE_ENTRY: 'UNSAFE_ENTRY',
  CRC_MISMATCH: 'CRC_MISMATCH',
  TOO_LARGE: 'TOO_LARGE',
  ZIP_BOMB: 'ZIP_BOMB',
});

export class ZipError extends Error {
  constructor(code, message, details = {}) {
    super(message || code);
    this.name = 'ZipError';
    this.code = code;
    this.details = details;
  }
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

/** CRC-32 (IEEE) of a byte buffer. */
export function crc32(bytes) {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i += 1) {
    crc = CRC_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/** Reject entry names that could escape a target directory or confuse parsers. */
export function isUnsafeEntryName(name) {
  if (typeof name !== 'string' || name.length === 0) return true;
  if (name.includes('\0')) return true;
  if (name.startsWith('/') || name.startsWith('\\')) return true;
  if (/^[A-Za-z]:/.test(name)) return true;
  if (name.includes('\\')) return true;
  const segments = name.split('/');
  for (const seg of segments) {
    if (seg === '..' || seg === '.') return true;
  }
  return false;
}

function findEocd(buf, maxCommentBytes) {
  const min = Math.max(0, buf.length - 22 - maxCommentBytes);
  for (let i = buf.length - 22; i >= min; i -= 1) {
    if (buf.readUInt32LE(i) === SIG_EOCD) {
      const commentLen = buf.readUInt16LE(i + 20);
      if (i + 22 + commentLen === buf.length) return i;
    }
  }
  return -1;
}

/**
 * Read a ZIP archive from memory.
 *
 * @param {Buffer|Uint8Array} input
 * @param {Partial<typeof ZIP_LIMITS>} [limitOverrides]
 * @returns {{entries: Map<string,{name:string,data:Buffer,method:number,size:number}>, names: string[], has:(n:string)=>boolean, read:(n:string)=>Buffer|null, stats:{entries:number, bytes:number}}}
 */
export function readZip(input, limitOverrides = {}) {
  const limits = { ...ZIP_LIMITS, ...(limitOverrides || {}) };
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(input ?? []);
  if (buf.length < 22) {
    throw new ZipError(ZIP_ERROR_CODES.NOT_A_ZIP, '不是有效的 ZIP：长度不足 22 字节');
  }
  const eocd = findEocd(buf, limits.maxCommentBytes);
  if (eocd < 0) {
    throw new ZipError(ZIP_ERROR_CODES.NOT_A_ZIP, '不是有效的 ZIP：找不到中央目录结束记录');
  }
  const diskNo = buf.readUInt16LE(eocd + 4);
  const cdDisk = buf.readUInt16LE(eocd + 6);
  const entriesOnDisk = buf.readUInt16LE(eocd + 8);
  const totalEntries = buf.readUInt16LE(eocd + 10);
  const cdSize = buf.readUInt32LE(eocd + 12);
  const cdOffset = buf.readUInt32LE(eocd + 16);
  if (diskNo !== 0 || cdDisk !== 0 || entriesOnDisk !== totalEntries) {
    throw new ZipError(ZIP_ERROR_CODES.INVALID_ZIP, '不支持多卷 ZIP');
  }
  if (totalEntries === 0xffff || cdOffset === 0xffffffff || cdSize === 0xffffffff) {
    throw new ZipError(ZIP_ERROR_CODES.UNSUPPORTED_ZIP64, '不支持 ZIP64 归档');
  }
  if (cdOffset + cdSize > eocd || cdOffset + cdSize > buf.length) {
    throw new ZipError(ZIP_ERROR_CODES.INVALID_ZIP, '中央目录越界');
  }
  if (totalEntries > limits.maxEntries) {
    throw new ZipError(ZIP_ERROR_CODES.TOO_LARGE, `ZIP 条目数超过上限（${totalEntries} > ${limits.maxEntries}）`);
  }

  const entries = new Map();
  let cursor = cdOffset;
  let totalUncompressed = 0;

  for (let index = 0; index < totalEntries; index += 1) {
    if (cursor + 46 > cdOffset + cdSize || buf.readUInt32LE(cursor) !== SIG_CENTRAL) {
      throw new ZipError(ZIP_ERROR_CODES.INVALID_ZIP, '中央目录条目损坏');
    }
    const flags = buf.readUInt16LE(cursor + 8);
    const method = buf.readUInt16LE(cursor + 10);
    const expectedCrc = buf.readUInt32LE(cursor + 16);
    const compSize = buf.readUInt32LE(cursor + 20);
    const uncompSize = buf.readUInt32LE(cursor + 24);
    const nameLen = buf.readUInt16LE(cursor + 28);
    const extraLen = buf.readUInt16LE(cursor + 30);
    const commentLen = buf.readUInt16LE(cursor + 32);
    const localOffset = buf.readUInt32LE(cursor + 42);
    const next = cursor + 46 + nameLen + extraLen + commentLen;
    if (next > cdOffset + cdSize) {
      throw new ZipError(ZIP_ERROR_CODES.INVALID_ZIP, '中央目录条目越界');
    }
    const nameRaw = buf.subarray(cursor + 46, cursor + 46 + nameLen);
    const name = nameRaw.toString('utf8');
    cursor = next;

    if ((flags & 0x0001) !== 0 || (flags & 0x0040) !== 0) {
      throw new ZipError(ZIP_ERROR_CODES.ENCRYPTED, 'ZIP 条目已加密', { entry: name });
    }
    if (method !== 0 && method !== 8) {
      throw new ZipError(
        ZIP_ERROR_CODES.UNSUPPORTED_COMPRESSION,
        `不支持的 ZIP 压缩方法 ${method}`,
        { entry: name },
      );
    }
    if (isUnsafeEntryName(name)) {
      throw new ZipError(ZIP_ERROR_CODES.UNSAFE_ENTRY, `ZIP 条目路径不安全：${name}`, { entry: name });
    }
    if (entries.has(name)) {
      throw new ZipError(ZIP_ERROR_CODES.INVALID_ZIP, `ZIP 中存在重复条目：${name}`, { entry: name });
    }
    if (uncompSize > limits.maxEntryBytes) {
      throw new ZipError(
        ZIP_ERROR_CODES.TOO_LARGE,
        `ZIP 条目解压后过大（${uncompSize} > ${limits.maxEntryBytes}）：${name}`,
        { entry: name },
      );
    }
    totalUncompressed += uncompSize;
    if (totalUncompressed > limits.maxTotalBytes) {
      throw new ZipError(
        ZIP_ERROR_CODES.TOO_LARGE,
        `ZIP 解压总量超过上限（${limits.maxTotalBytes} 字节）`,
      );
    }
    if (
      uncompSize >= limits.ratioFloorBytes &&
      uncompSize / Math.max(1, compSize) > limits.maxCompressionRatio
    ) {
      throw new ZipError(
        ZIP_ERROR_CODES.ZIP_BOMB,
        `疑似 ZIP 炸弹：条目压缩比过高（${name}，${uncompSize}/${compSize}）`,
        { entry: name, uncompressedSize: uncompSize, compressedSize: compSize },
      );
    }
    if (localOffset + 30 > buf.length || buf.readUInt32LE(localOffset) !== SIG_LOCAL) {
      throw new ZipError(ZIP_ERROR_CODES.INVALID_ZIP, `ZIP 本地文件头损坏：${name}`, { entry: name });
    }
    const localNameLen = buf.readUInt16LE(localOffset + 26);
    const localExtraLen = buf.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + localNameLen + localExtraLen;
    const dataEnd = dataStart + compSize;
    if (dataEnd > buf.length) {
      throw new ZipError(ZIP_ERROR_CODES.INVALID_ZIP, `ZIP 条目数据越界：${name}`, { entry: name });
    }
    const raw = buf.subarray(dataStart, dataEnd);
    let data;
    if (method === 0) {
      if (compSize !== uncompSize) {
        throw new ZipError(ZIP_ERROR_CODES.INVALID_ZIP, `存储条目大小不一致：${name}`, { entry: name });
      }
      data = Buffer.from(raw);
    } else {
      try {
        data = inflateRawSync(raw, { maxOutputLength: limits.maxEntryBytes });
      } catch (err) {
        if (err && (err.code === 'ERR_BUFFER_TOO_LARGE' || /maxOutputLength|Cannot create a Buffer larger/i.test(String(err.message)))) {
          throw new ZipError(
            ZIP_ERROR_CODES.TOO_LARGE,
            `ZIP 条目解压后超过上限：${name}`,
            { entry: name },
          );
        }
        throw new ZipError(ZIP_ERROR_CODES.INVALID_ZIP, `ZIP 条目解压失败：${name}`, { entry: name, cause: String(err?.message ?? err) });
      }
    }
    if (data.length !== uncompSize) {
      throw new ZipError(
        ZIP_ERROR_CODES.INVALID_ZIP,
        `ZIP 条目解压大小与目录不一致：${name}（${data.length} != ${uncompSize}）`,
        { entry: name },
      );
    }
    const actualCrc = crc32(data);
    if (actualCrc !== expectedCrc) {
      throw new ZipError(
        ZIP_ERROR_CODES.CRC_MISMATCH,
        `ZIP 条目 CRC 校验失败：${name}`,
        { entry: name, expected: expectedCrc, actual: actualCrc },
      );
    }
    entries.set(name, { name, data, method, size: data.length });
  }

  const names = [...entries.keys()];
  return {
    entries,
    names,
    has: (name) => entries.has(name),
    read: (name) => entries.get(name)?.data ?? null,
    stats: { entries: entries.size, bytes: totalUncompressed },
  };
}
