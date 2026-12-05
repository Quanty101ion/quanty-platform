/**
 * Chibi Quanty stickers: the PNG files in public/ (512 px on the long side, transparent, fit Telegram static stickers)
 * and a ZIP of all of them for one-click download. The ZIP is built once (stored, no compression: PNGs are already
 * compressed) and kept in memory.
 */
import { crc32 } from 'node:zlib';
import { publicFile } from './http-util.ts';

export const STICKERS = ['wave', 'happy', 'cheer', 'heart', 'thumbs', 'wow', 'sleepy', 'think'] as const;
export const stickerFile = (n: string) => `chibi-${n}.png`;
export const stickerDownloadName = (n: string) => `Quanty-chibi-${n}.png`;

/** A minimal ZIP (method 0 = stored). Names must be ASCII. */
export function buildZip(files: { name: string; data: Uint8Array }[]): Buffer {
  const DOS_TIME = 0, DOS_DATE = (46 << 9) | (12 << 5) | 5; // 2026-12-05, fixed, so the bytes are reproducible
  const local: Buffer[] = [], central: Buffer[] = [];
  let offset = 0;
  for (const f of files) {
    const name = Buffer.from(f.name, 'ascii'), data = Buffer.from(f.data), crc = crc32(data);
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(0x0800, 6); lh.writeUInt16LE(0, 8);
    lh.writeUInt16LE(DOS_TIME, 10); lh.writeUInt16LE(DOS_DATE, 12); lh.writeUInt32LE(crc, 14);
    lh.writeUInt32LE(data.length, 18); lh.writeUInt32LE(data.length, 22); lh.writeUInt16LE(name.length, 26); lh.writeUInt16LE(0, 28);
    local.push(lh, name, data);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(0x0800, 8); ch.writeUInt16LE(0, 10);
    ch.writeUInt16LE(DOS_TIME, 12); ch.writeUInt16LE(DOS_DATE, 14); ch.writeUInt32LE(crc, 16);
    ch.writeUInt32LE(data.length, 20); ch.writeUInt32LE(data.length, 24); ch.writeUInt16LE(name.length, 28);
    ch.writeUInt32LE(offset, 42);
    central.push(ch, name);
    offset += lh.length + name.length + data.length;
  }
  const cd = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, cd, end]);
}

let zip: Buffer | null = null;
export async function stickersZip(): Promise<Buffer> {
  if (!zip) zip = buildZip(await Promise.all(STICKERS.map(async n => ({ name: stickerDownloadName(n), data: await publicFile(stickerFile(n)) }))));
  return zip;
}
