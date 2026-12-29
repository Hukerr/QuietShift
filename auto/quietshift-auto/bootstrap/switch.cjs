'use strict';
const {need}=require('./format.cjs');

// One long-lived desktop, one polling clock. Only an idle channel may hand
// over. Both generations see a non-owning view of the very same target.
function switchboard(initial,onClosed) {
  let live,clock,opening,desktop,params,checking,switching,closing;
  let stopped=false;
  async function attach(api) {
    const channel=await api.channel({...params,intervalMs:0},async controlled=>{
      if (!desktop) desktop=await opening(controlled);
      return Object.freeze({...desktop,close:async()=>{}});
    });
    try {
      need(channel && ['check','close','status'].every(k=>typeof channel[k]==='function') &&
        !channel.status().closed && desktop && !desktop.status().failed,'channel handshake');
      return channel;
    } catch(e) {await channel?.close?.();throw e;}
  }
  function idle() {
    if(stopped || !live || checking || switching) return false;
    const c=live.status(),s=desktop.status();
    return !c.checking && !c.closed && !c.queuedVersion && !c.attemptingVersion &&
      !s.failed && !s.closed && s.phase==='idle' && !s.updater.trialVersion;
  }
  function poll(ms) {
    clearTimeout(clock);
    if(stopped || !params.intervalMs) return;
    clock=setTimeout(()=>check().catch(params.onError),ms);
    clock.unref();
  }
  function check() {
    if(stopped) return Promise.reject(Error('Release channel closed'));
    if(switching) return switching.catch(()=>{}).then(check);
    if(!checking) {
      clearTimeout(clock);
      checking=Promise.resolve().then(()=>live.check()).finally(()=>{
        checking=null;
        const n=live.status().failures;
        poll(n ? Math.min(params.intervalMs,30000,250*2**Math.min(7,n-1)) : params.intervalMs);
      });
    }
    return checking;
  }
  function swap(api,confirm) {
    if(!idle()) return false;
    clearTimeout(clock);
    switching=(async()=>{
      const next=await attach(api);
      try {
        need(!stopped,'session ended');
        await confirm();
      } catch(e) {await next.close();throw e;}
      const old=live;
      live=next;
      await old.close().catch(params.onError);
      return true;
    })().finally(()=>{switching=null;poll(0);});
    return switching;
  }
  async function close() {
    if(!closing) {
      stopped=true;clearTimeout(clock);
      closing=(async()=>{
        await switching?.catch(()=>{});
        try {await live?.close();}
        finally {
          try {await desktop?.close();}
          finally {await onClosed();}
        }
      })();
    }
    return closing;
  }
  async function open(opts,openTarget) {
    need(!params,'duplicate channel');
    params=opts;opening=openTarget;
    try {
      live=await attach(initial);
      poll(0);
      return Object.freeze({target:desktop,check,close,status:()=>live.status()});
    } catch(e) {await desktop?.close();throw e;}
  }
  return {open,swap,idle,close,
    ready:()=>Boolean(!stopped && live && desktop && !live.status().closed)};
}
module.exports={switchboard};
