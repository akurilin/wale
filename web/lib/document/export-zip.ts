import { promisify } from "node:util";
import { deflateRaw, deflateRawSync } from "node:zlib";

const deflateRawAsync = promisify(deflateRaw);

export type ZipCompression = "deflate" | "store";

export type ZipEntryInput = {
  name: string;
  content: string | Uint8Array;
  /**
   * Use `"store"` for already-compressed binary formats (PNG, JPEG, WebP) to
   * avoid burning CPU and inflating memory; defaults to `"deflate"`.
   */
  compression?: ZipCompression;
};

// Standard IEEE 802.3 CRC-32 lookup table used by PKZIP headers.
const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let j = 0; j < 8; j++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(data: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < data.length; i++) {
    crc = CRC32_TABLE[(crc ^ data[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function toDosTimeDate(date: Date): { time: number; dosDate: number } {
  const year = Math.max(1980, date.getUTCFullYear());
  const month = date.getUTCMonth() + 1;
  const day = date.getUTCDate();
  const hours = date.getUTCHours();
  const minutes = date.getUTCMinutes();
  const seconds = Math.floor(date.getUTCSeconds() / 2);

  const time = (hours << 11) | (minutes << 5) | seconds;
  const dosDate = ((year - 1980) << 9) | (month << 5) | day;
  return { time, dosDate };
}

function buildEntryHeaders({
  nameBytes,
  method,
  time,
  dosDate,
  checksum,
  compressedLength,
  rawLength,
  offset,
}: {
  nameBytes: Buffer;
  method: 0 | 8;
  time: number;
  dosDate: number;
  checksum: number;
  compressedLength: number;
  rawLength: number;
  offset: number;
}): { localHeader: Buffer; centralHeader: Buffer } {
  // Local file header (30 bytes + filename)
  const localHeader = Buffer.alloc(30);
  localHeader.writeUInt32LE(0x04034b50, 0); // local header signature
  localHeader.writeUInt16LE(20, 4); // version needed to extract (2.0)
  localHeader.writeUInt16LE(0x0800, 6); // UTF-8 filename flag
  localHeader.writeUInt16LE(method, 8); // 0 = store, 8 = deflate
  localHeader.writeUInt16LE(time, 10);
  localHeader.writeUInt16LE(dosDate, 12);
  localHeader.writeUInt32LE(checksum, 14);
  localHeader.writeUInt32LE(compressedLength, 18);
  localHeader.writeUInt32LE(rawLength, 22);
  localHeader.writeUInt16LE(nameBytes.length, 26);
  localHeader.writeUInt16LE(0, 28); // extra field length

  // Central directory header (46 bytes + filename)
  const centralHeader = Buffer.alloc(46);
  centralHeader.writeUInt32LE(0x02014b50, 0); // central dir signature
  centralHeader.writeUInt16LE(20, 4); // version made by
  centralHeader.writeUInt16LE(20, 6); // version needed
  centralHeader.writeUInt16LE(0x0800, 8); // UTF-8 filename flag
  centralHeader.writeUInt16LE(method, 10);
  centralHeader.writeUInt16LE(time, 12);
  centralHeader.writeUInt16LE(dosDate, 14);
  centralHeader.writeUInt32LE(checksum, 16);
  centralHeader.writeUInt32LE(compressedLength, 20);
  centralHeader.writeUInt32LE(rawLength, 24);
  centralHeader.writeUInt16LE(nameBytes.length, 28);
  centralHeader.writeUInt16LE(0, 30); // extra length
  centralHeader.writeUInt16LE(0, 32); // comment length
  centralHeader.writeUInt16LE(0, 34); // disk number start
  centralHeader.writeUInt16LE(0, 36); // internal file attributes
  centralHeader.writeUInt32LE(0, 38); // external file attributes
  centralHeader.writeUInt32LE(offset, 42); // relative offset of local header

  return { localHeader, centralHeader };
}

function buildEocd(
  entryCount: number,
  centralDirLength: number,
  centralDirOffset: number,
): Buffer {
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4); // disk number
  eocd.writeUInt16LE(0, 6); // start disk
  eocd.writeUInt16LE(entryCount, 8);
  eocd.writeUInt16LE(entryCount, 10);
  eocd.writeUInt32LE(centralDirLength, 12);
  eocd.writeUInt32LE(centralDirOffset, 16);
  eocd.writeUInt16LE(0, 20); // archive comment length
  return eocd;
}

function toRawBytes(content: string | Uint8Array): Uint8Array {
  return typeof content === "string" ? Buffer.from(content, "utf8") : content;
}

/**
 * Streams a standard PKZIP 2.0 archive one entry at a time using async deflate
 * (for text/JSON) or zero-compression STORE (for already-compressed images).
 * Keeps peak memory bounded to a single entry plus central directory headers
 * so large workspaces never exhaust Render's 512 MB RAM limit.
 */
export function createStreamingZipStream(
  entries: AsyncIterable<ZipEntryInput> | Iterable<ZipEntryInput>,
): ReadableStream<Uint8Array> {
  const { time, dosDate } = toDosTimeDate(new Date());
  const centralChunks: Buffer[] = [];
  let offset = 0;
  let entryCount = 0;

  let iterator:
    | AsyncIterator<ZipEntryInput>
    | Iterator<ZipEntryInput>
    | null = null;

  return new ReadableStream<Uint8Array>({
    start() {
      iterator =
        Symbol.asyncIterator in entries
          ? (entries as AsyncIterable<ZipEntryInput>)[Symbol.asyncIterator]()
          : (entries as Iterable<ZipEntryInput>)[Symbol.iterator]();
    },
    async pull(controller) {
      if (!iterator) {
        controller.close();
        return;
      }

      const next = await iterator.next();
      if (next.done) {
        const centralDirectory = Buffer.concat(centralChunks);
        const eocd = buildEocd(entryCount, centralDirectory.length, offset);
        if (centralDirectory.length > 0) {
          controller.enqueue(new Uint8Array(centralDirectory));
        }
        controller.enqueue(new Uint8Array(eocd));
        controller.close();
        iterator = null;
        return;
      }

      const entry = next.value;
      const nameBytes = Buffer.from(entry.name, "utf8");
      const rawBytes = toRawBytes(entry.content);
      const useStore = entry.compression === "store";
      const method: 0 | 8 = useStore ? 0 : 8;
      const payload = useStore ? rawBytes : await deflateRawAsync(rawBytes);
      const checksum = crc32(rawBytes);

      const { localHeader, centralHeader } = buildEntryHeaders({
        nameBytes,
        method,
        time,
        dosDate,
        checksum,
        compressedLength: payload.byteLength,
        rawLength: rawBytes.byteLength,
        offset,
      });

      controller.enqueue(new Uint8Array(localHeader));
      controller.enqueue(new Uint8Array(nameBytes));
      if (payload.byteLength > 0) {
        controller.enqueue(
          payload instanceof Uint8Array ? payload : new Uint8Array(payload),
        );
      }

      centralChunks.push(centralHeader, nameBytes);
      offset += localHeader.length + nameBytes.length + payload.byteLength;
      entryCount += 1;
    },
    async cancel() {
      if (iterator && typeof iterator.return === "function") {
        await iterator.return();
      }
      iterator = null;
    },
  });
}

/**
 * Builds a standard PKZIP archive in memory (useful for small archives/tests).
 */
export function buildZipBuffer(entries: ZipEntryInput[]): Buffer {
  const { time, dosDate } = toDosTimeDate(new Date());
  const localChunks: Uint8Array[] = [];
  const centralChunks: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBytes = Buffer.from(entry.name, "utf8");
    const rawBytes = toRawBytes(entry.content);
    const useStore = entry.compression === "store";
    const method: 0 | 8 = useStore ? 0 : 8;
    const payload = useStore ? rawBytes : deflateRawSync(rawBytes);
    const checksum = crc32(rawBytes);

    const { localHeader, centralHeader } = buildEntryHeaders({
      nameBytes,
      method,
      time,
      dosDate,
      checksum,
      compressedLength: payload.byteLength,
      rawLength: rawBytes.byteLength,
      offset,
    });

    localChunks.push(localHeader, nameBytes, payload);
    centralChunks.push(centralHeader, nameBytes);
    offset += localHeader.length + nameBytes.length + payload.byteLength;
  }

  const centralDirectory = Buffer.concat(centralChunks);
  const eocd = buildEocd(entries.length, centralDirectory.length, offset);

  return Buffer.concat([...localChunks, centralDirectory, eocd]);
}
