
// Keep the original Studio file picker and add a single-file import.
(() => {
  const trial = document.createElement('button');
  trial.type = 'button';
  trial.id = 'rcImport';
  trial.className = 'soft';
  trial.textContent = '导入 .qsrelease';
  const input = document.createElement('input');
  input.type='file'; input.accept='.qsrelease'; input.hidden=true;
  trial.onclick=()=>input.click();
  input.onchange=async()=>{
    const blob=input.files[0];
    if(!blob || busy) return;
    input.value='';
    const form=trial.form;
    const controls=[...form.elements].filter(e=>!e.disabled);
    const targetId=id;
    busy=true;
    controls.forEach(e=>e.disabled=true);
    trial.textContent='校验发布包…';
    const error=form.querySelector('.error');
    error.textContent='';
    discardPreview();
    files=[];
    form.querySelector('#picks').replaceChildren();
    form.querySelector('#picks').hidden=true;
    form.querySelector('#entries').replaceChildren();
    form.querySelector('#fileCount').textContent='尚未选择文件';
    $('#uploadStatus').hidden=true;
    badge.textContent=tips;
    try {
      const p=await readRelease(blob);
      if(!form.isConnected || targetId!==id) return;
      if(p.id!==id || p.kind!==app.kind) throw Error('发布包所属应用或框架与当前项目不一致。');
      if(p.target!=='electron' && p.target!==state.platform) throw Error('发布包的系统或架构与 Studio 不一致。');
      pick(p.parts.map(part=>new File([part.file],part.name)));
      if(files.length!==p.parts.length) throw Error('资源清单不完整，请重新构建。');
      for(const name of ['entry','hooks','page']){
        const field=form.elements[name];
        if(field) field.value=p[name];
      }
      const title=form.elements.title;
      if(!title.value)title.value=app.name+' · v'+nextVersion();
      $('#uploadStatus').hidden=true;
      $('#rcResult').textContent=p.parts.length+' 个文件 · 入口 '+p.entry+' · 清单 '+p.checksum.slice(0,12)+'…';
    } catch(e){
      files=[];
      form.querySelector('#picks').replaceChildren();
      form.querySelector('#entries').replaceChildren();
      form.querySelector('#fileCount').textContent='尚未选择文件';
      error.textContent=e.message;
    }
    finally {
      controls.forEach(e=>e.disabled=false);
      trial.textContent='导入 .qsrelease';
      busy=false;
    }
  };
  const badge=document.createElement('small');
  badge.id='rcResult';
  const tips='用 qs build 生成单文件发布包。导入后请检查入口和资源，再预检与签名。';
  new MutationObserver(()=>{
    const picker=dialog.querySelector('#picker');
    if(!picker || picker.contains(trial))return;
    badge.textContent=tips;
    picker.querySelector('.wrap').prepend(trial,input);
    picker.querySelector('.wrap').after(badge);
  }).observe(dialog,{subtree:true,childList:true});
  dialog.addEventListener('change',event=>{
    if(event.target!==input && event.target.closest('#picker'))badge.textContent=tips;
  });
  document.querySelector('.brand small').textContent='RC1';
})();

(() => {
  // The demo uses real files picked by the operator and the normal publication dialog.
  new MutationObserver(()=>{
    if (!state?.local || !owner() || app?.id!=='quietshift.demo.ledger' || !latest ||
        !['home','versions'].includes(page) || !main.childElementCount ||
        main.querySelector('.rcGuide') || app.archived || !state.root?.includes('RC1-Demo')) return;
    const guide=document.createElement('div');
    guide.className='rcGuide';
    const next=latest.version===1?'02-分类小计':'03-单笔分析';
    const label=latest.version===1?'从「简账」的支出总览升级到分类小计':'回到账本窗口，暂停输入片刻以便交接';
    const copy=latest.version===1?'选择解压目录中「示例更新」里的 '+next+'.qsrelease，预检后按 100% 签名发布。':
      '升级后在「更新监控」查看客户端回报。还可以继续发布 03-单笔分析，或在「版本管理」中回退。';
    guide.innerHTML='<div><b>'+label+'</b><p>'+copy+'</p><small>独立体验区 · 仅限样例数据 · 关闭简账主窗口会停止本次体验</small></div>';
    if (latest.percent===100 && !latest.paused && !frozen() && !state.busy && latest.version<3) {
      const button=document.createElement('button');
      button.textContent='选择示例更新';
      button.className='primary';
      button.onclick=()=>{
        if(dialog.open||busy)return;
        publication();
        queueMicrotask(()=>dialog.querySelector('#rcImport')?.click());
      };
      guide.append(button);
    }
    main.prepend(guide);
  }).observe(main,{childList:true});
})();
