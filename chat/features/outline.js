window.chatOutline = (messages, show) => {
  const titles = messages.querySelectorAll('.question, .markdown h1, .markdown h2, .markdown h3');
  const items = [];
  for (const node of titles) {
    const b = document.createElement('button');
    b.className = 'item';
    b.textContent = (node.classList.contains('question') ? '问 · ' : '　') + node.textContent.slice(0, 70);
    b.onclick = () => {
      document.querySelector('dialog').close();
      node.scrollIntoView({ block: 'start' });
    };
    items.push(b);
  }
  show('已加载的对话目录', ...(items.length ? items : ['对话开始后，在这里定位问题和标题。']));
};
