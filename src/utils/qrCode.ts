/**
 * Lightweight, zero-dependency ISO/IEC 18004 QR Code Matrix & SVG Path Generator
 * Supports Byte mode with Error Correction Level M (Versions 1..6, up to 106 UTF-8 bytes).
 */

const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);

(() => {
  let x = 1;
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) {
    GF_EXP[i] = GF_EXP[i - 255];
  }
})();

function gfMul(a: number, b: number): number {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[GF_LOG[a] + GF_LOG[b]];
}

function rsGeneratorPoly(degree: number): number[] {
  let poly = [1];
  for (let i = 0; i < degree; i++) {
    const next = new Array(poly.length + 1).fill(0);
    const factor = GF_EXP[i];
    for (let j = 0; j < poly.length; j++) {
      next[j] ^= poly[j];
      next[j + 1] ^= gfMul(poly[j], factor);
    }
    poly = next;
  }
  return poly;
}

function rsRemainder(data: number[], ecCount: number): number[] {
  const gen = rsGeneratorPoly(ecCount);
  const res = new Array(data.length + ecCount).fill(0);
  for (let i = 0; i < data.length; i++) res[i] = data[i];
  for (let i = 0; i < data.length; i++) {
    const factor = res[i];
    if (factor !== 0) {
      for (let j = 0; j < gen.length; j++) {
        res[i + j] ^= gfMul(gen[j], factor);
      }
    }
  }
  return res.slice(data.length);
}

interface QrVersionSpec {
  version: number;
  size: number;
  dataCodewords: number;
  ecPerBlock: number;
  blocks: number;
  align: number[];
}

// Error Correction Level M specs for Versions 1..6
const QR_VERSIONS: QrVersionSpec[] = [
  { version: 1, size: 21, dataCodewords: 16, ecPerBlock: 10, blocks: 1, align: [] },
  { version: 2, size: 25, dataCodewords: 28, ecPerBlock: 16, blocks: 1, align: [6, 18] },
  { version: 3, size: 29, dataCodewords: 44, ecPerBlock: 26, blocks: 1, align: [6, 22] },
  { version: 4, size: 33, dataCodewords: 64, ecPerBlock: 18, blocks: 2, align: [6, 26] },
  { version: 5, size: 37, dataCodewords: 86, ecPerBlock: 24, blocks: 2, align: [6, 30] },
  { version: 6, size: 41, dataCodewords: 108, ecPerBlock: 16, blocks: 4, align: [6, 34] },
];

function encodeByteData(text: string): { spec: QrVersionSpec; codewords: number[] } {
  const bytes = Array.from(new TextEncoder().encode(text));
  const spec =
    QR_VERSIONS.find((v) => bytes.length + 2 <= v.dataCodewords) ||
    QR_VERSIONS[QR_VERSIONS.length - 1];

  const maxBytes = spec.dataCodewords - 2;
  const payload = bytes.slice(0, maxBytes);

  const bits: number[] = [];
  const pushBits = (val: number, len: number) => {
    for (let i = len - 1; i >= 0; i--) bits.push((val >> i) & 1);
  };

  // Mode 0100 (Byte), 8-bit length (for V1..V9)
  pushBits(0b0100, 4);
  pushBits(payload.length, 8);
  for (const b of payload) pushBits(b, 8);

  const maxBits = spec.dataCodewords * 8;
  const terminator = Math.min(4, maxBits - bits.length);
  for (let i = 0; i < terminator; i++) bits.push(0);
  while (bits.length % 8 !== 0) bits.push(0);

  const data: number[] = [];
  for (let i = 0; i < bits.length; i += 8) {
    let byte = 0;
    for (let j = 0; j < 8; j++) byte = (byte << 1) | bits[i + j];
    data.push(byte);
  }
  const padBytes = [0xec, 0x11];
  let padIdx = 0;
  while (data.length < spec.dataCodewords) {
    data.push(padBytes[padIdx % 2]);
    padIdx++;
  }

  // Split into blocks & compute Reed-Solomon ECC
  const blockSize = Math.floor(spec.dataCodewords / spec.blocks);
  const dataBlocks: number[][] = [];
  const ecBlocks: number[][] = [];
  let offset = 0;
  for (let b = 0; b < spec.blocks; b++) {
    const slice = data.slice(offset, offset + blockSize);
    offset += blockSize;
    dataBlocks.push(slice);
    ecBlocks.push(rsRemainder(slice, spec.ecPerBlock));
  }

  const codewords: number[] = [];
  for (let i = 0; i < blockSize; i++) {
    for (let b = 0; b < spec.blocks; b++) codewords.push(dataBlocks[b][i]);
  }
  for (let i = 0; i < spec.ecPerBlock; i++) {
    for (let b = 0; b < spec.blocks; b++) codewords.push(ecBlocks[b][i]);
  }

  return { spec, codewords };
}

export function generateQrMatrix(text: string): boolean[][] {
  const { spec, codewords } = encodeByteData(text);
  const n = spec.size;
  const grid: number[][] = Array.from({ length: n }, () => new Array(n).fill(-1));
  const reserved: boolean[][] = Array.from({ length: n }, () => new Array(n).fill(false));

  const setModule = (r: number, c: number, dark: boolean, isReserved = true) => {
    if (r < 0 || r >= n || c < 0 || c >= n) return;
    grid[r][c] = dark ? 1 : 0;
    if (isReserved) reserved[r][c] = true;
  };

  const drawFinder = (r0: number, c0: number) => {
    for (let dr = -1; dr <= 7; dr++) {
      for (let dc = -1; dc <= 7; dc++) {
        const r = r0 + dr;
        const c = c0 + dc;
        if (r < 0 || r >= n || c < 0 || c >= n) continue;
        const inOuter = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
        const dark =
          inOuter &&
          (dr === 0 || dr === 6 || dc === 0 || dc === 6 || (dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4));
        setModule(r, c, dark, true);
      }
    }
  };

  drawFinder(0, 0);
  drawFinder(0, n - 7);
  drawFinder(n - 7, 0);

  // Timing patterns
  for (let i = 8; i < n - 8; i++) {
    setModule(6, i, i % 2 === 0, true);
    setModule(i, 6, i % 2 === 0, true);
  }

  // Alignment patterns
  if (spec.align.length >= 2) {
    for (const rCenter of spec.align) {
      for (const cCenter of spec.align) {
        if (reserved[rCenter][cCenter]) continue;
        for (let dr = -2; dr <= 2; dr++) {
          for (let dc = -2; dc <= 2; dc++) {
            const dark = Math.max(Math.abs(dr), Math.abs(dc)) !== 1;
            setModule(rCenter + dr, cCenter + dc, dark, true);
          }
        }
      }
    }
  }

  // Dark module & reserve format info
  setModule(n - 8, 8, true, true);
  for (let i = 0; i < 9; i++) {
    if (!reserved[8][i]) setModule(8, i, false, true);
    if (!reserved[i][8]) setModule(i, 8, false, true);
  }
  for (let i = 0; i < 8; i++) {
    if (!reserved[8][n - 1 - i]) setModule(8, n - 1 - i, false, true);
    if (!reserved[n - 1 - i][8]) setModule(n - 1 - i, 8, false, true);
  }

  // Place data bits (Mask 0: (r + c) % 2 === 0)
  const bits: number[] = [];
  for (const cw of codewords) {
    for (let i = 7; i >= 0; i--) bits.push((cw >> i) & 1);
  }

  let bitIdx = 0;
  let upward = true;
  for (let col = n - 1; col > 0; col -= 2) {
    if (col === 6) col--;
    for (let step = 0; step < n; step++) {
      const r = upward ? n - 1 - step : step;
      for (let dc = 0; dc < 2; dc++) {
        const c = col - dc;
        if (reserved[r][c]) continue;
        const bit = bitIdx < bits.length ? bits[bitIdx++] : 0;
        const masked = (r + c) % 2 === 0 ? bit ^ 1 : bit;
        grid[r][c] = masked;
      }
    }
    upward = !upward;
  }

  // Format information for ECC Level M (00) + Mask 0 (000) -> 101010000010010 (0x5412)
  const formatBits = 0b101010000010010;
  for (let i = 0; i < 15; i++) {
    const bit = ((formatBits >> (14 - i)) & 1) === 1;
    // Around top-left
    if (i < 6) setModule(8, i, bit, true);
    else if (i < 8) setModule(8, i + 1, bit, true);
    else if (i === 8) setModule(7, 8, bit, true);
    else setModule(14 - i, 8, bit, true);

    // Around top-right and bottom-left
    if (i < 8) setModule(n - 1 - i, 8, bit, true);
    else setModule(8, n - 15 + i, bit, true);
  }

  return grid.map((row) => row.map((v) => v === 1));
}

export function generateQrSvgString(text: string, sizePx = 192): string {
  const matrix = generateQrMatrix(text);
  const n = matrix.length;
  const quiet = 2;
  const total = n + quiet * 2;
  let d = "";
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      if (matrix[r][c]) {
        d += `M${c + quiet},${r + quiet}h1v1h-1z`;
      }
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${total} ${total}" width="${sizePx}" height="${sizePx}" shape-rendering="crispEdges"><rect width="${total}" height="${total}" fill="#ffffff"/><path d="${d}" fill="#0f172a"/></svg>`;
}
