import { openTasks } from 'quietshift';
import { openProject, openNative, packApp, Native } from 'quietshift-native';
import type { TauriAdapter } from '../tauri/adapter';

type Draft = { text: string };
async function start(service: ReturnType<typeof openTasks>): Promise<Native<Draft>> {
  const app = await openProject<Draft>({root:'.', python:'python.exe',
    onHost(host) { console.log(host.framework, host.version); },
    tasks:{service, types:['panorama'], allowSubmit:true},
    onProgress(row) { console.log(row.reusedBytes); }
  });
  const state: string | undefined = app.checkpoint()?.state.text;
  const {result} = await app.job<boolean>({op:'example',state});
  if (!result) await app.close();
  return app;
}

function surface(win: TauriAdapter) {
  return win.registerState<Draft>({capture:()=>({text:'文'}), restore(s) { console.log(s.text); },
    onActive(active) { if(active) void win.tasks?.read<string>('sunset',0,16).then(x=>x.events[0].data); }});
}

function base() {
  const raw: Buffer = packApp({entry:'writer.py',framework:'python',version:1,blockDir:'cache'});
  console.log(raw.length);
  return openNative({appId:'example', publicKey:'public key', updateUrl:'https://example.org/latest.qsu',
    frameworks:['tauri'], baseFile:'base.qsapp', cacheDir:'cache'});
}
export {start, surface, base};
