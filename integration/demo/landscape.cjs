'use strict';

// Standalone demo task. A fixed palette, layered ridges and reflected light.
// No editor text, filenames, renderer code or network inputs enter this worker.
const { crc32, deflateSync } = require('node:zlib');
const { createHash } = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');

function chunk(type, data) {
  const raw = Buffer.alloc(12 + data.length);
  raw.writeUInt32BE(data.length);
  raw.write(type, 4, 'ascii');
  data.copy(raw, 8);
  raw.writeUInt32BE(crc32(raw.subarray(4, raw.length - 4)), raw.length - 4);
  return raw;
}
function png(pixels, w, h) {
  const head = Buffer.alloc(13);
  head.writeUInt32BE(w);
  head.writeUInt32BE(h, 4);
  head[8] = 8;
  head[9] = 2;
  return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', head),
    chunk('IDAT', deflateSync(pixels)), chunk('IEND', Buffer.alloc(0))]);
}
const { sin, cos, exp, abs, floor, min, max } = Math;
const fade = (a,b,t) => a + (b-a)*min(1,max(0,t));
function grain(x,y) {
  const q = sin(x * 73.482 + y * 126.17) * 17362.42;
  return q - floor(q);
}
function mountain(x, n) {
  const p = 3.25 * x + 4.7 * n;
  return 0.28 + 0.093 * n + 0.10*sin(p*1.91) + 0.027*cos(p*7.3) +
    0.009*sin(p*22.4) + 0.005*cos(p*54.1) + 0.002*sin(p*114.1);
}
const W = 1920, H = 1080, horizon = 0.627;
const palette = [[196,166,139],[155,152,132],[100,133,123],[62,106,100],[29,76,76]];
function row(pixels, y) {
  const v = y / H;
  const lake = v > horizon;
  const wave = max(0,v-horizon);
  const d = sin(y*0.19)*0.5 + grain(0,y) - 0.75;
  let i = y * (W*3 + 1) + 1;
  for (let x = 0; x < W; x++) {
    const t = x/W;
    const u = t + wave*(0.06*d + 0.016*sin(x*0.054+y));
    const h = lake ? horizon - wave*(0.8 + 0.09*d + 0.04*sin(x*0.023 + y)) : v;
    const light = exp(-9*(u-0.66)**2 - 8*(h-0.31)**2);
    const mix = h*1.6 + light*0.38;
    let r = fade(111,255,mix), g = fade(161,204,mix), b = fade(171,143,mix);
    const sun = ((u-0.66)*W)**2 + ((h-0.18)*H)**2;
    const haze = max(0, 1-sun/145000) ** 3;
    r += haze*42; g += haze*22; b += haze*8;
    if (sun < 78*78) { r = 255; g = 244; b = 197; }
    for (let n = 0; n < 5; n++) {
      const top = mountain(u,n) - (n === 4 ? 1.15*abs(u-0.54)**2 : 0);
      if (h < top) continue;
      const k = min(0.5,(h-top)*2.5) * (n < 3 ? 1 : 0.28);
      const c = palette[n];
      r = fade(c[0],255,k); g = fade(c[1],225,k); b = fade(c[2],192,k);
    }
    if (lake) {
      const ripple = 0.19*sin(y*1.7+sin(x*0.02))+0.25*grain(floor(x/23),y);
      const a = 0.44 + 1.2*wave + ripple*0.45;
      r = fade(r,37,a); g = fade(g,100,a); b = fade(b,104,a);
      const glow = exp(-((u-0.66)**2)/(0.001 + wave*0.045)) * (0.4 + ripple*1.8);
      r = fade(r,255,glow); g = fade(g,213,glow); b = fade(b,143,glow);
    }
    // Small sailboat and its reflection.
    const reflected = v > 0.732;
    const bx = ((reflected ? u : t)-0.38)*W;
    const by = ((reflected ? 1.464-v : v)-0.72)*H;
    if ((abs(bx+2) < 47 && by > 0 && by < 14-abs(bx)*0.26) ||
        (abs(bx) < 1.8 && by < 4 && by > -104)) {
      r = 20; g = 55; b = 55;
    } else if (by < -5 && bx > 3 && bx < (by+100)*0.44) {
      r = 255; g = 236; b = 193;
    } else if (by < -5 && bx < -4 && -bx < (by+85)*0.5) {
      r = 207; g = 108; b = 70;
    }
    if (reflected && r > 178 && abs(bx) < 45 && by < 14 && by > -108) {
      r = fade(r,44,0.58); g = fade(g,96,0.58); b = fade(b,104,0.58);
    }
    pixels[i++] = min(255,r); pixels[i++] = min(255,g); pixels[i++] = min(255,b);
  }
}

exports.landscape = async function landscape({ test }, { emit, signal }) {
  const pixels = Buffer.alloc((W*3 + 1) * H);
  for (let y = 0; y < H; y += 12) {
    const thumbnail = Buffer.alloc(320 * 2 * 3);
    for (let i = 0; i < 12; i++) row(pixels, y+i);
    for (let i = 0; i < 640; i++) {
      const offset = (y + floor(i / 320)*6 + 3) * (W*3 + 1) + 1 + 3*((i%320)*6+3);
      pixels.copy(thumbnail, i*3, offset, offset+3);
    }
    emit({ rows: y+12, tile: thumbnail.toString('base64') });
    // Pace the preview so all three handovers can be seen even on fast CPUs.
    await delay(test ? 110 : 460, undefined, { signal });
  }
  const data = png(pixels, W, H);
  for (let i = 0; i < data.length; i += 16384) {
    emit({ png: data.subarray(i, i+16384).toString('base64') });
  }
  return { bytes: data.length, sha256: createHash('sha256').update(data).digest('hex') };
};
