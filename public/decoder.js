// Decodes the text printed by a Game Boy Printer emulator (e.g. the Arduino
// "raw packet" serial output) into images.
//
// Packet layout, sent by the Game Boy with the printer's reply in the last two bytes:
//   88 33 | CMD | COMPRESSION | LEN_LO LEN_HI | PAYLOAD[LEN] | SUM_LO SUM_HI | DEVICE_ID STATUS

export const TILE_BYTES = 16;
export const TILES_PER_ROW = 20; // printer is 160px wide
export const DEFAULT_PALETTE_BYTE = 0xe4; // index 0..3 -> white, light, dark, black

const COMMAND_PRINT = 0x02;
const COMMAND_DATA = 0x04;
const PACKET_OVERHEAD = 10; // sync(2) + header(4) + checksum(2) + reply(2)

/** Pull hex byte values out of pasted text, ignoring comment and JSON lines. */
export function parseHexBytes(text) {
  const cleaned = text
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split(/\r?\n/)
    .filter((line) => !/^\s*(\/\/|#|!|\{)/.test(line))
    .join('\n');

  const bytes = [];
  for (const match of cleaned.matchAll(/\b(?:0x)?([0-9a-f]{2})\b/gi)) {
    bytes.push(parseInt(match[1], 16));
  }
  return bytes;
}

/** Split a byte stream into printer packets. */
export function parsePackets(bytes) {
  const packets = [];
  let truncated = false;
  let i = 0;

  while (i < bytes.length - 1) {
    if (bytes[i] !== 0x88 || bytes[i + 1] !== 0x33) {
      i++;
      continue;
    }
    if (i + 6 > bytes.length) {
      truncated = true;
      break;
    }

    const command = bytes[i + 2];
    const compressed = bytes[i + 3] === 1;
    const length = bytes[i + 4] | (bytes[i + 5] << 8);
    const end = i + PACKET_OVERHEAD + length;
    if (end > bytes.length) {
      truncated = true;
      break;
    }

    const payload = bytes.slice(i + 6, i + 6 + length);
    const checksum = bytes[i + 6 + length] | (bytes[i + 7 + length] << 8);
    let sum = command + bytes[i + 3] + bytes[i + 4] + bytes[i + 5];
    for (const b of payload) sum += b;

    packets.push({
      command,
      compressed,
      payload,
      checksumOk: (sum & 0xffff) === checksum,
      status: bytes[i + 9 + length],
    });
    i = end;
  }

  return { packets, truncated };
}

/** Undo the printer's run-length encoding. */
export function decompress(data) {
  const out = [];
  let i = 0;
  while (i < data.length) {
    const control = data[i++];
    if (control & 0x80) {
      // Repeat the next byte (control - 0x80 + 2) times
      const count = (control & 0x7f) + 2;
      const value = data[i++];
      for (let n = 0; n < count; n++) out.push(value);
    } else {
      // Copy the next (control + 1) bytes as-is
      const count = control + 1;
      out.push(...data.slice(i, i + count));
      i += count;
    }
  }
  return out;
}

/**
 * Group packets into images. DATA packets accumulate tiles; a PRINT packet sets
 * their palette, and a PRINT with a non-zero bottom margin finishes the image
 * (prints with a zero bottom margin continue onto the same strip of paper).
 */
export function packetsToImages(packets) {
  const images = [];
  let rows = []; // { bytes, paletteByte }
  let pending = [];

  const finishImage = () => {
    if (rows.length) images.push(rows);
    rows = [];
  };

  for (const packet of packets) {
    if (packet.command === COMMAND_DATA && packet.payload.length) {
      pending.push(packet.compressed ? decompress(packet.payload) : packet.payload);
    } else if (packet.command === COMMAND_PRINT) {
      const [, margins = 0, paletteByte = 0] = packet.payload;
      for (const bytes of pending) rows.push({ bytes, paletteByte: paletteByte || DEFAULT_PALETTE_BYTE });
      pending = [];
      if ((margins & 0x0f) !== 0) finishImage();
    }
  }

  // Data with no PRINT after it (e.g. a cut-off paste) is still worth showing
  for (const bytes of pending) rows.push({ bytes, paletteByte: DEFAULT_PALETTE_BYTE });
  finishImage();

  return images.map(toShadeImage);
}

/** Turn raw tile bytes (no packet framing) into a single image. */
export function tilesToImage(bytes) {
  return toShadeImage([{ bytes, paletteByte: DEFAULT_PALETTE_BYTE }]);
}

/**
 * Convert 2bpp Game Boy tiles to an array of shades (0 = white .. 3 = black),
 * laid out 20 tiles per row.
 */
function toShadeImage(chunks) {
  const tileCount = chunks.reduce((n, c) => n + Math.floor(c.bytes.length / TILE_BYTES), 0);
  const width = TILES_PER_ROW * 8;
  const height = Math.ceil(tileCount / TILES_PER_ROW) * 8;
  const shades = new Uint8Array(width * height);

  let tile = 0;
  for (const { bytes, paletteByte } of chunks) {
    for (let t = 0; t + TILE_BYTES <= bytes.length; t += TILE_BYTES, tile++) {
      const tileX = (tile % TILES_PER_ROW) * 8;
      const tileY = Math.floor(tile / TILES_PER_ROW) * 8;
      for (let y = 0; y < 8; y++) {
        const low = bytes[t + y * 2];
        const high = bytes[t + y * 2 + 1];
        for (let x = 0; x < 8; x++) {
          const bit = 7 - x;
          const colorIndex = (((high >> bit) & 1) << 1) | ((low >> bit) & 1);
          shades[(tileY + y) * width + tileX + x] = (paletteByte >> (colorIndex * 2)) & 0x03;
        }
      }
    }
  }

  return { width, height, shades };
}

/** Decode pasted emulator output into images plus some stats for the UI. */
export function decode(text) {
  const bytes = parseHexBytes(text);
  const hasPackets = bytes.some((b, i) => b === 0x88 && bytes[i + 1] === 0x33);

  if (!hasPackets) {
    // Older "tile mode" output: one 16-byte tile per line, no packet framing
    const images = bytes.length >= TILE_BYTES ? [tilesToImage(bytes)] : [];
    return { images, mode: 'tiles', packetCount: 0, checksumErrors: 0, truncated: false };
  }

  const { packets, truncated } = parsePackets(bytes);
  return {
    images: packetsToImages(packets),
    mode: 'packets',
    packetCount: packets.length,
    checksumErrors: packets.filter((p) => !p.checksumOk).length,
    truncated,
  };
}
