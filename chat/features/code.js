window.enhanceCode = (root, copy) => {
  for (const code of root.querySelectorAll('pre > code')) {
    const b = document.createElement('button');
    b.textContent = '复制代码';
    b.onclick = () => copy(code.textContent);
    code.parentNode.prepend(b);
  }
};
