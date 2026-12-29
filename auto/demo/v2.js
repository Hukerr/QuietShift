'use strict';
const edition = {
  version:'2.0',
  recount(text) {
    const length = [...text.replace(/\s/gu,'')].length;
    const lines = text.split('\n').filter(s=>s.trim()).length;
    document.getElementById('extra').textContent = length+' 字  ·  '+lines+' 段';
  }
};
