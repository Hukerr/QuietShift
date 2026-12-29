import {init, build, provision, inspect, refresh, openClient, scan, type ClientOptions} from 'quietshift-rc';

export async function configure(profile: string, dir: string, runtime: string) {
  if (!scan('source',runtime).ready) return;
  const project = init('source',{id:'notes.test',kind:'assist',out:'t',python:runtime});
  const release = await build('t','notes.qsrelease');
  if (release.files!==project.files) throw new Error('File count');
  const params: ClientOptions<{ text: string }> = {
    local:true,checkInterval:1000,initial:{state:{text:'Hello'},bounds:null},
    onRelease(event) { if(event.type==='superseded')console.log(event.by); },
    onPhase(event) { console.log(event.pid); },
    onProgress(event) { console.log(event.reusedBytes); },
    onHost(event) { console.log(event.origin); }
  };
  const info = await provision(profile,dir,{local:true,report:true,runtime});
  if (!info.registered) return;
  await refresh(dir,profile);
  if ((await inspect(dir)).pending>1) return;
  const host = await openClient(dir, params);
  try {
    const ready: number | null = await host.check();
    const id: number | null = host.status().version;
    console.log(host.checkpoint()?.state.text, id, ready, (await host.flush())?.durable);
    console.log((await host.job<boolean>({op:'sample'})).result);
  } finally {console.log((await host.close())?.lost);}
}
// @ts-expect-error One API covers the supported desktop frameworks only.
init('not-an-app', {kind:'other'});
// @ts-expect-error Telemetry requires an explicit boolean.
void provision('file','dir',{report: 1});
