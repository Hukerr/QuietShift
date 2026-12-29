'use strict';

const { createHash } = require('node:crypto');
const { setTimeout: wait } = require('node:timers/promises');

// A miniature landscape, rendered in four passes. A column is the stable unit
// of work. The Tk and browser views both paint the same indexed thread colors.
function column(x) {
  const { sin, cos, abs } = Math;
  let result = '';
  const ragged = (x * 17 % 5) * .34;
  const ridge = 25 + 5 * sin(x / 21) + 3 * cos(x / 8) + ragged;
  const hills = 30 + 7 * sin(x / 26 + 2) + 2 * sin(x / 7) + ragged;
  const coast = 34 + 6 * cos(x / 34) + 2 * sin(x / 12) + ragged;
  for (let y = 0; y < 64; y++) {
    let c = y < 8 ? 0 : y < 16 ? 1 : 2;
    if ((x - 220) ** 2 + (y - 20) ** 2 < 13 ** 2) c = 3;
    if ((y === 11 && x > 37 && x < 87) || (y === 13 && x > 24 && x < 68) ||
        (y === 16 && x > 232 && x < 273) || (y === 9 && x > 119 && x < 141)) c = 2;
    if (y >= ridge) c = 4;
    if (y >= hills) c = 5;
    if (y >= coast) c = 6;
    if (y >= 40) {
      c = y < 44 ? 2 : y < 51 ? 8 : 9;
      if (((x + y * 77) % 41 < 10 || (x * 7 + y * 89) % 113 < 9) && y % 3 === 0) c = 1;
      if (abs(x - 220 + 3 * sin(y * 7)) < 13 + 7 * sin(y * 3) && y % 2) c = y < 55 ? 7 : 2;
      if (x < (y - 44) * 5 + 7 * sin(y) || x > 320 - (y - 52) * 4) c = 6;
      if (y === 53 && x >= 122 && x < 144 || y === 54 && x > 123 && x < 143) c = 10;
    }
    if (x === 133 && y >= 32 && y <= 53) c = 10;
    if (y > 32 && y < 52 && (x < 133 && x > 133 - (y - 32) * .63 ||
        x > 134 && x < 134 + (y - 32) * .44)) c = x < 133 ? 3 : 7;
    for (const [a,b] of [[162,14],[170,11],[178,16]]) {
      if (abs(x-a) <= 3 && y === b - Math.ceil(abs(x-a) / 2)) c = 6;
    }
    result += c.toString(16);
  }
  return result;
}

exports.panorama = async function (_input, { emit, signal }) {
  const columns = [];
  for (const pass of [0,2,1,3]) {
    for (let x = pass; x < 320; x += 4) {
      signal.throwIfAborted();
      const colors = columns[x] = column(x);
      emit({x, colors, span: pass === 0 ? 4 : pass === 2 ? 2 : 1});
      await wait(pass === 0 ? 10 : 76, null, { signal });
    }
  }
  return { columns: columns.length, sha256: createHash('sha256').update(columns.join('')).digest('hex') };
};
