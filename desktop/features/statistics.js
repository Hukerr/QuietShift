'use strict';

// Embedded only in version 2. This is derived from the draft on every edit,
// never persisted in the shared snapshot or required by version 1.
window.draftStatistics = text => {
  const lines = text.split('\n').filter(line => /\S/u.test(line)).length;
  const han = text.match(/\p{Script=Han}/gu)?.length ?? 0;
  return '非空行 ' + lines + ' · 汉字 ' + han;
};
