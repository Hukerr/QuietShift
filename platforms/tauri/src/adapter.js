(() => {
  'use strict';
  if (window !== window.top) return;
  let hooks, native, post, active = false, composing = false, held = false;
  let last = 0, ticket = 0;
  const waiting = new Map();
  const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
  function capture() {
    const data = hooks.capture();
    if (data === undefined || data?.then) throw Error('Expected a synchronous state value');
    return data;
  }
  function changed() {
    if (!active) return;
    last = performance.now();
    post({event:'state', data:capture()}).catch(console.error);
  }
  function request(op, data) {
    if (!active || !native.tasks || waiting.size >= 32) return Promise.reject(Error('Task bridge is unavailable'));
    const id = ++ticket;
    return new Promise((resolve, reject) => {
      const finish = (fn, value) => {
        if (!waiting.delete(id)) return;
        clearTimeout(timeout);
        fn(value);
      };
      const timeout = setTimeout(() => finish(reject, Error('Task reply timed out')), 10000);
      waiting.set(id, r => r.error ? finish(reject, Error(r.error)) : finish(resolve,r.value));
      Promise.resolve().then(() => post({event:'task', data:{op, ticket:id, ...data}}))
        .catch(e => finish(reject,e));
    });
  }
  const tasks = Object.freeze({
    list: limit => request('list',{limit}),
    get: key => request('get',{key}),
    read: (key,after,limit) => request('read',{key,after,limit}),
    submit: input => request('submit',{request:input}),
    cancel: key => request('cancel',{key})
  });
  function seal() {
    const was = active;
    active = false;
    document.body.inert = true;
    for (const resolve of waiting.values()) resolve({error:'Host detached'});
    if (was) hooks.onActive?.(false);
  }
  function snapshot(msg) {
    const frozen = msg.method === 'freeze', final = frozen || msg.params?.afterFocus;
    if (!frozen && (composing || held || hooks.isBusy?.() || !final &&
        (!msg.native.focused || msg.native.minimized || msg.native.maximized ||
         !document.hasFocus() || performance.now() - last < native.idleTime))) {
      return {busy:true};
    }
    const state = capture();
    if (final) seal();
    return {state, bounds:msg.native.bounds};
  }
  async function handle(msg) {
    const {method,params} = msg;
    native = msg.native;
    switch (method) {
      case 'hello': return {protocol:'quietshift/desktop/1',version:native.version,pid:native.pid};
      case 'restore':
        seal();
        return !params || (await hooks.restore(params.state)) !== false;
      case 'show':
        if (!params?.verifyFocus) return true;
        for(let i = 0; i < 14 && !document.hasFocus(); i++) await pause(16);
        return document.hasFocus();
      case 'hide': seal(); return true;
      case 'snapshot':
      case 'freeze': return snapshot(msg);
      case 'engage':
        document.body.inert = false;
        active = true;
        hooks.onActive?.(true);
        changed();
        return true;
      case 'health':
        return active && native.visible && !document.body.inert &&
          (!hooks.healthCheck || await hooks.healthCheck() === true);
      case 'job':
        if (!hooks.onJob) throw Error('No job handler');
        return (await hooks.onJob(params)) ?? null;
      default: throw Error('Unknown desktop method');
    }
  }
  function registerState(options) {
    if (hooks || !document.body || typeof options.capture !== 'function' || typeof options.restore !== 'function') {
      throw Error('Register state once after loading the body');
    }
    hooks = options;
    const {Channel,invoke} = window.__TAURI__.core;
    const pipe = new Channel();
    post = data => invoke('quietshift_send',{data});
    pipe.onmessage = async msg => {
      if (msg.method === 'task.reply') { waiting.get(msg.ticket)?.(msg); return; }
      try { await post({id:msg.id,result:await handle(msg)}); }
      catch(e) { await post({id:msg.id,error:String(e).slice(0,300)}); }
    };
    document.body.inert = true;
    return invoke('quietshift_attach',{pipe});
  }
  addEventListener('compositionstart', () => { composing = true; },true);
  addEventListener('compositionend', () => { composing = false; changed(); },true);
  addEventListener('pointerdown', () => { held = true; },true);
  for(const type of ['pointerup','pointercancel','blur']) addEventListener(type, () => { held = false; },true);
  Object.defineProperty(window,'quietshift',{value:Object.freeze({
    registerState, changed,
    get version() { return native?.version; },
    get origin() { return native?.origin; },
    get active() { return active; },
    get tasks() { return native?.tasks ? tasks : undefined; }
  })});
})();