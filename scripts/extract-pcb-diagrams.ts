import fs from 'fs';
import path from 'path';
import zlib from 'zlib';
import { getDocumentProxy, getResolvedPDFJS } from 'unpdf';

const CRC_TABLE = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  CRC_TABLE[n] = c >>> 0;
}
function crc32(b: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < b.length; i++) c = CRC_TABLE[(c ^ b[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function pngChunk(type: string, d: Buffer): Buffer {
  const t = Buffer.from(type, 'ascii');
  const lb = Buffer.allocUnsafe(4);
  lb.writeUInt32BE(d.length, 0);
  const cb = Buffer.allocUnsafe(4);
  cb.writeUInt32BE(crc32(Buffer.concat([t, d])), 0);
  return Buffer.concat([lb, t, d, cb]);
}

function encodePdfImageToPng(img: { width: number; height: number; data: Uint8Array | Uint8ClampedArray }): Buffer {
  const width = Number(img.width);
  const height = Number(img.height);
  const data = img.data;
  let colorType = 2;
  let bitDepth = 8;
  let rowBytes = width * 3;

  if (data.length === width * height * 4) {
    colorType = 6;
    bitDepth = 8;
    rowBytes = width * 4;
  } else if (data.length === width * height * 3) {
    colorType = 2;
    bitDepth = 8;
    rowBytes = width * 3;
  } else if (data.length === width * height) {
    colorType = 0;
    bitDepth = 8;
    rowBytes = width;
  } else if (data.length === Math.ceil(width / 8) * height) {
    colorType = 0;
    bitDepth = 1;
    rowBytes = Math.ceil(width / 8);
  } else {
    throw new Error('Unsupported size ' + data.length);
  }

  const raw = Buffer.allocUnsafe((rowBytes + 1) * height);
  for (let y = 0; y < height; y++) {
    const srcOff = y * rowBytes;
    const dstOff = y * (rowBytes + 1);
    raw[dstOff] = 0;
    raw.set(data.subarray(srcOff, srcOff + rowBytes), dstOff + 1);
  }

  const ihdr = Buffer.allocUnsafe(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = bitDepth;
  ihdr[9] = colorType;
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const compressed = zlib.deflateSync(raw, { level: 6 });
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  return Buffer.concat([sig, pngChunk('IHDR', ihdr), pngChunk('IDAT', compressed), pngChunk('IEND', Buffer.alloc(0))]);
}

function getPdfObj(page: any, name: string): Promise<any> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Timeout ' + name)), 5000);
    const done = (obj: any) => {
      clearTimeout(timer);
      resolve(obj);
    };
    if (page.objs.has(name)) {
      done(page.objs.get(name));
    } else if (page.commonObjs?.has?.(name)) {
      done(page.commonObjs.get(name));
    } else {
      page.objs.get(name, done);
    }
  });
}

const files = [
  { shift: 'apr21_s1', path: 'public/assets/aistudio/1793786865_MHT-CET-2026-PCB-Apr-21-Shift-1-Question-Paper_41e7ac6f.pdf' },
  { shift: 'apr22_s2', path: 'public/assets/aistudio/1793786874_MHT-CET-2026-PCB-Apr-22-Shift-2-Question-Paper_f2f87e21.pdf' },
  { shift: 'apr23_s2', path: 'public/assets/aistudio/1793786878_MHT-CET-2026-PCB-Apr-23-Shift-2-Question-Paper_ea83e268.pdf' },
  { shift: 'apr24_s2', path: 'public/assets/aistudio/1793786879_MHT-CET-2026-PCB-Apr-24-Shift-2-Question-Paper_bcf95e3c.pdf' },
  { shift: 'apr25_s2', path: 'public/assets/aistudio/1793786881_MHT-CET-2026-PCB-Apr-25-Shift-2-Question-Paper_bbbc6477.pdf' }
];

async function main() {
  const pdfjs = await getResolvedPDFJS();
  const OPS = pdfjs.OPS;
  fs.mkdirSync('public/assets/diagrams/pcb', { recursive: true });

  const summary: Record<string, string[]> = {};

  for (const f of files) {
    summary[f.shift] = [];
    const buf = fs.readFileSync(f.path);
    const pdfDoc = await getDocumentProxy(new Uint8Array(buf));
    for (let p = 1; p <= pdfDoc.numPages; p++) {
      const page = await pdfDoc.getPage(p);
      const opList = await page.getOperatorList();
      for (let idx = 0; idx < opList.fnArray.length; idx++) {
        if (opList.fnArray[idx] === OPS.paintImageXObject) {
          const name = opList.argsArray[idx][0];
          if (p === 1 || name.includes('g_d0') || name.includes('g_d1')) continue;
          try {
            const obj = await getPdfObj(page, name);
            if (obj && obj.width && obj.height && obj.width > 50 && obj.height > 50) {
              // Collegedunia footer logo is exactly 1791x603
              if (obj.width === 1791 && obj.height === 603) continue;
              const png = encodePdfImageToPng(obj);
              const fileName = `${f.shift}_p${p}_${name}.png`;
              const outPath = path.join('public/assets/diagrams/pcb', fileName);
              fs.writeFileSync(outPath, png);
              const info = `${fileName} (${obj.width}x${obj.height}, ${(png.length / 1024).toFixed(1)} KB)`;
              summary[f.shift].push(info);
              console.log(`[${f.shift}] Extracted ${info}`);
            }
          } catch (e: any) {
            // skip
          }
        }
      }
    }
  }

  console.log('\n--- Extraction Complete ---');
  for (const [k, v] of Object.entries(summary)) {
    console.log(`${k}: ${v.length} diagram images extracted`);
  }
}

main().catch(console.error);
