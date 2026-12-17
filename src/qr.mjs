// A small QR code encoder: byte mode, error correction level M, versions 1 to 10
// (up to 213 bytes), which is plenty for a pairing address. ISO/IEC 18004.

// Per version: error correction bytes per block, then [blocks, data bytes] groups.
const BLOCKS = [
  null,
  [10, [1, 16]],
  [16, [1, 28]],
  [26, [1, 44]],
  [18, [2, 32]],
  [24, [2, 43]],
  [16, [4, 27]],
  [18, [4, 31]],
  [22, [2, 38], [2, 39]],
  [22, [3, 36], [2, 37]],
  [26, [4, 43], [1, 44]],
];
const ALIGNMENT = [
  null, [], [6, 18], [6, 22], [6, 26], [6, 30], [6, 34],
  [6, 22, 38], [6, 24, 42], [6, 26, 46], [6, 28, 50],
];

const EXP = new Array(255);
const LOG = new Array(256);
for (let i = 0, x = 1; i < 255; i += 1) {
  EXP[i] = x;
  LOG[x] = i;
  x <<= 1;
  if (x & 0x100) {
    x ^= 0x11d;
  }
}
const multiply = (a, b) => (a && b ? EXP[(LOG[a] + LOG[b]) % 255] : 0);

function errorCorrection(data, count) {
  let generator = [1];
  for (let i = 0; i < count; i += 1) {
    const next = new Array(generator.length + 1).fill(0);
    generator.forEach((coefficient, j) => {
      next[j] ^= coefficient;
      next[j + 1] ^= multiply(coefficient, EXP[i]);
    });
    generator = next;
  }
  const remainder = new Array(count).fill(0);
  for (const byte of data) {
    const factor = byte ^ remainder.shift();
    remainder.push(0);
    for (let i = 0; i < count; i += 1) {
      remainder[i] ^= multiply(generator[i + 1], factor);
    }
  }
  return remainder;
}

const blockSizes = (version) =>
  BLOCKS[version].slice(1).flatMap(([count, size]) => new Array(count).fill(size));

function encodeBytes(bytes, version) {
  const sizes = blockSizes(version);
  const capacity = sizes.reduce((sum, size) => sum + size, 0);
  const bits = [];
  const push = (value, length) => {
    for (let i = length - 1; i >= 0; i -= 1) {
      bits.push((value >> i) & 1);
    }
  };
  push(0b0100, 4);
  push(bytes.length, version < 10 ? 8 : 16);
  for (const byte of bytes) {
    push(byte, 8);
  }
  push(0, Math.min(4, capacity * 8 - bits.length));
  push(0, (8 - (bits.length % 8)) % 8);
  const data = [];
  for (let i = 0; i < bits.length; i += 8) {
    data.push(parseInt(bits.slice(i, i + 8).join(""), 2));
  }
  for (let pad = 0xec; data.length < capacity; pad ^= 0xec ^ 0x11) {
    data.push(pad);
  }

  const blocks = [];
  for (let i = 0, offset = 0; i < sizes.length; offset += sizes[i], i += 1) {
    blocks.push(data.slice(offset, offset + sizes[i]));
  }
  const eccCount = BLOCKS[version][0];
  const eccBlocks = blocks.map((block) => errorCorrection(block, eccCount));
  const result = [];
  for (let i = 0; i < Math.max(...sizes); i += 1) {
    for (const block of blocks) {
      if (i < block.length) {
        result.push(block[i]);
      }
    }
  }
  for (let i = 0; i < eccCount; i += 1) {
    for (const block of eccBlocks) {
      result.push(block[i]);
    }
  }
  return result;
}

const MASKS = [
  (x, y) => (x + y) % 2 === 0,
  (x, y) => y % 2 === 0,
  (x) => x % 3 === 0,
  (x, y) => (x + y) % 3 === 0,
  (x, y) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0,
  (x, y) => ((x * y) % 2) + ((x * y) % 3) === 0,
  (x, y) => (((x * y) % 2) + ((x * y) % 3)) % 2 === 0,
  (x, y) => (((x + y) % 2) + ((x * y) % 3)) % 2 === 0,
];

function checkBits(value, length, polynomial) {
  let remainder = value;
  for (let i = 0; i < length; i += 1) {
    remainder = (remainder << 1) ^ ((remainder >> (length - 1)) * polynomial);
  }
  return (value << length) | remainder;
}

function penalty(grid) {
  const size = grid.length;
  let score = 0;
  let dark = 0;
  const lines = [...grid, ...grid.map((_, x) => grid.map((row) => row[x]))];
  for (const line of lines) {
    let run = 1;
    for (let i = 1; i <= size; i += 1) {
      if (i < size && line[i] === line[i - 1]) {
        run += 1;
      } else {
        score += run >= 5 ? run - 2 : 0;
        run = 1;
      }
    }
    const text = line.map(Number).join("");
    for (let i = 0; i + 11 <= size; i += 1) {
      const part = text.slice(i, i + 11);
      score += part === "10111010000" || part === "00001011101" ? 40 : 0;
    }
  }
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      dark += grid[y][x] ? 1 : 0;
      if (x && y && grid[y][x] === grid[y][x - 1] && grid[y][x] === grid[y - 1][x] && grid[y][x] === grid[y - 1][x - 1]) {
        score += 3;
      }
    }
  }
  return score + Math.floor(Math.abs((dark * 20) / (size * size) - 10)) * 10;
}

// Returns rows of booleans, true for a dark square, without the quiet border.
export function encodeQr(text) {
  const bytes = [...Buffer.from(text, "utf8")];
  let version = 1;
  const fits = (v) =>
    4 + (v < 10 ? 8 : 16) + bytes.length * 8 <= blockSizes(v).reduce((sum, size) => sum + size, 0) * 8;
  while (version <= 10 && !fits(version)) {
    version += 1;
  }
  if (version > 10) {
    throw new Error("條碼內容過長");
  }

  const size = version * 4 + 17;
  const grid = Array.from({ length: size }, () => new Array(size).fill(false));
  const fixed = Array.from({ length: size }, () => new Array(size).fill(false));
  const set = (x, y, dark) => {
    grid[y][x] = Boolean(dark);
    fixed[y][x] = true;
  };

  for (let i = 0; i < size; i += 1) {
    set(6, i, i % 2 === 0);
    set(i, 6, i % 2 === 0);
  }
  for (const [cx, cy] of [[3, 3], [size - 4, 3], [3, size - 4]]) {
    for (let dy = -4; dy <= 4; dy += 1) {
      for (let dx = -4; dx <= 4; dx += 1) {
        const x = cx + dx;
        const y = cy + dy;
        if (x >= 0 && x < size && y >= 0 && y < size) {
          const ring = Math.max(Math.abs(dx), Math.abs(dy));
          set(x, y, ring !== 2 && ring !== 4);
        }
      }
    }
  }
  const centres = ALIGNMENT[version];
  const last = centres.length - 1;
  centres.forEach((cx, i) => {
    centres.forEach((cy, j) => {
      if ((i === 0 && j === 0) || (i === 0 && j === last) || (i === last && j === 0)) {
        return;
      }
      for (let dy = -2; dy <= 2; dy += 1) {
        for (let dx = -2; dx <= 2; dx += 1) {
          set(cx + dx, cy + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
        }
      }
    });
  });

  const drawFormat = (mask) => {
    const bits = checkBits(mask, 10, 0x537) ^ 0x5412; // Level M is 00.
    const bit = (i) => (bits >> i) & 1;
    for (let i = 0; i <= 5; i += 1) set(8, i, bit(i));
    set(8, 7, bit(6));
    set(8, 8, bit(7));
    set(7, 8, bit(8));
    for (let i = 9; i < 15; i += 1) set(14 - i, 8, bit(i));
    for (let i = 0; i < 8; i += 1) set(size - 1 - i, 8, bit(i));
    for (let i = 8; i < 15; i += 1) set(8, size - 15 + i, bit(i));
    set(8, size - 8, true);
  };
  drawFormat(0);
  if (version >= 7) {
    const bits = checkBits(version, 12, 0x1f25);
    for (let i = 0; i < 18; i += 1) {
      const a = size - 11 + (i % 3);
      const b = Math.floor(i / 3);
      set(a, b, (bits >> i) & 1);
      set(b, a, (bits >> i) & 1);
    }
  }

  const words = encodeBytes(bytes, version);
  let index = 0;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) {
      right = 5;
    }
    for (let step = 0; step < size; step += 1) {
      for (let j = 0; j < 2; j += 1) {
        const x = right - j;
        const upward = ((right + 1) & 2) === 0;
        const y = upward ? size - 1 - step : step;
        if (!fixed[y][x] && index < words.length * 8) {
          grid[y][x] = Boolean((words[index >> 3] >> (7 - (index & 7))) & 1);
          index += 1;
        }
      }
    }
  }

  const flip = (mask) => {
    for (let y = 0; y < size; y += 1) {
      for (let x = 0; x < size; x += 1) {
        if (!fixed[y][x] && MASKS[mask](x, y)) {
          grid[y][x] = !grid[y][x];
        }
      }
    }
  };
  let best = 0;
  let bestScore = Infinity;
  for (let mask = 0; mask < 8; mask += 1) {
    flip(mask);
    drawFormat(mask);
    const score = penalty(grid);
    if (score < bestScore) {
      best = mask;
      bestScore = score;
    }
    flip(mask);
  }
  flip(best);
  drawFormat(best);
  return grid;
}

// An SVG path drawing every dark square, with the four-square quiet border included.
export function qrToSvg(text) {
  const grid = encodeQr(text);
  const border = 4;
  const parts = [];
  grid.forEach((row, y) => {
    row.forEach((dark, x) => {
      if (dark) {
        parts.push(`M${x + border} ${y + border}h1v1h-1z`);
      }
    });
  });
  return { size: grid.length + border * 2, path: parts.join("") };
}
