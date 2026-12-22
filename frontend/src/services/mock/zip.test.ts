import { describe, expect, it } from 'vitest';
import { buildZip, crc32 } from './zip';

const enc = new TextEncoder();

describe('crc32', () => {
  it('matches the standard check value', () => {
    expect(crc32(enc.encode('123456789'))).toBe(0xcbf43926);
    expect(crc32(new Uint8Array())).toBe(0);
  });
});

describe('buildZip', () => {
  it('writes local headers, a central directory and an end record', () => {
    const zip = buildZip([
      { name: 'a.txt', data: enc.encode('hello') },
      { name: 'b.txt', data: enc.encode('world!') },
    ]);
    const view = new DataView(zip.buffer);
    expect(view.getUint32(0, true)).toBe(0x04034b50);

    const end = zip.length - 22;
    expect(view.getUint32(end, true)).toBe(0x06054b50);
    expect(view.getUint16(end + 10, true)).toBe(2); // entries
    const centralSize = view.getUint32(end + 12, true);
    const centralOffset = view.getUint32(end + 16, true);
    expect(centralOffset + centralSize).toBe(end);
    expect(view.getUint32(centralOffset, true)).toBe(0x02014b50);

    // The first entry's data follows its 30-byte header and name, uncompressed.
    expect(view.getUint32(14, true)).toBe(crc32(enc.encode('hello')));
    expect(new TextDecoder().decode(zip.slice(35, 40))).toBe('hello');
  });

  it('renames duplicates so nothing is overwritten on extract', () => {
    const zip = buildZip([
      { name: 'notes.txt', data: enc.encode('1') },
      { name: 'notes.txt', data: enc.encode('2') },
    ]);
    const text = new TextDecoder().decode(zip);
    expect(text).toContain('notes (2).txt');
  });

  it('builds an empty archive', () => {
    const zip = buildZip([]);
    expect(zip.length).toBe(22);
  });
});
