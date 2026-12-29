window.installFind = ($, loadAll) => {
  let matches = [], index = 0;
  function clear() {
    for (const node of matches) node.classList.remove('match');
  }
  function move(by) {
    clear();
    if (matches.length) {
      index = (index + by + matches.length) % matches.length;
      matches[index].classList.add('match');
      matches[index].scrollIntoView({ block: 'center' });
    }
    $('hits').textContent = (matches.length ? index + 1 : 0) + ' / ' + matches.length;
  }
  function search() {
    clear();
    const q = $('needle').value.trim().toLowerCase();
    matches = q ? [...$('messages').querySelectorAll('article')].filter(n =>
      n.querySelector('.question,.markdown').textContent.toLowerCase().includes(q)) : [];
    index = 0;
    move(0);
  }
  $('needle').oninput = search;
  $('needle').onkeydown = e => {
    if (e.key === 'Enter') move(e.shiftKey ? -1 : 1);
    if (e.key === 'Escape') $('endfind').click();
  };
  $('prev').onclick = () => move(-1);
  $('next').onclick = () => move(1);
  $('endfind').onclick = () => {
    clear();
    matches = [];
    $('findbox').hidden = true;
    $('draft').focus();
  };
  $('find').hidden = false;
  $('find').onclick = () => loadAll(() => {
    $('findbox').hidden = false;
    $('needle').focus();
    $('needle').select();
    search();
  });
};
