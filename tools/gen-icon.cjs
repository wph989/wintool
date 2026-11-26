// 生成统一的工具箱 PNG、Windows ICO 和 TypeScript 内嵌数据。
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');

const width = 32;
const height = 32;
const background = [37, 59, 83, 255];
const foreground = [255, 255, 255, 255];
const accent = [244, 190, 79, 255];

function crc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const name = Buffer.from(type, 'ascii');
  const body = Buffer.concat([name, data]);
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const checksum = Buffer.alloc(4);
  checksum.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, checksum]);
}

const pixels = Buffer.alloc(width * height * 4);
for (let y = 0; y < height; y++) {
  for (let x = 0; x < width; x++) {
    const cx = x + 0.5;
    const cy = y + 0.5;
    const handle = cx >= 11 && cx <= 21 && cy >= 7 && cy <= 12 && !(cx > 13 && cx < 19 && cy > 9);
    const box = cx >= 6 && cx <= 26 && cy >= 12 && cy <= 25;
    const seam = box && cy >= 17 && cy <= 19;
    const latch = cx >= 14 && cx <= 18 && cy >= 16 && cy <= 21;
    const color = latch ? accent : handle || (box && !seam) ? foreground : background;
    color.forEach((value, channel) => { pixels[(y * width + x) * 4 + channel] = value; });
  }
}

// PNG 行首的过滤字节让图像可由 Windows 图标解码器直接读取。
const scanlines = Buffer.alloc(height * (1 + width * 4));
for (let y = 0; y < height; y++) {
  pixels.copy(scanlines, y * (1 + width * 4) + 1, y * width * 4, (y + 1) * width * 4);
}
const header = Buffer.alloc(13);
header.writeUInt32BE(width, 0);
header.writeUInt32BE(height, 4);
header[8] = 8;
header[9] = 6;
const png = Buffer.concat([
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
  chunk('IHDR', header),
  chunk('IDAT', zlib.deflateSync(scanlines)),
  chunk('IEND', Buffer.alloc(0)),
]);

// 托盘 API 使用 ICO；把 PNG 放入 ICO 容器可以保留透明度且无需额外依赖。
const directory = Buffer.alloc(22);
directory.writeUInt16LE(1, 2);
directory.writeUInt16LE(1, 4);
directory[6] = width;
directory[7] = height;
directory.writeUInt16LE(1, 10);
directory.writeUInt16LE(32, 12);
directory.writeUInt32LE(png.length, 14);
directory.writeUInt32LE(directory.length, 18);
const ico = Buffer.concat([directory, png]);

const root = path.join(__dirname, '..');
fs.mkdirSync(path.join(root, 'assets'), { recursive: true });
fs.mkdirSync(path.join(root, 'src', 'core'), { recursive: true });
fs.writeFileSync(path.join(root, 'assets', 'icon.png'), png);
fs.writeFileSync(path.join(root, 'assets', 'icon.ico'), ico);
fs.writeFileSync(path.join(root, 'src', 'core', 'icon.ts'),
  `// 由 tools/gen-icon.cjs 生成，勿手改\nexport const iconBase64 = '${ico.toString('base64')}';\n`, 'utf8');
console.log(`assets/icon.png ${png.length} bytes; assets/icon.ico ${ico.length} bytes`);
