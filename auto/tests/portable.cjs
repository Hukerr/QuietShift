'use strict';
const fs=require('node:fs');
const path=require('node:path');
const {setup,release}=require('../quietshift-auto/publish.cjs');
const root=process.argv[2];
const app=path.join(root,'app'),key=path.join(root,'fixture.pem');
async function main(){
  fs.mkdirSync(app);
  fs.copyFileSync(path.join(root,'v1.exe'),path.join(app,'Note.exe'));
  setup(app,'https://example.invalid/latest.qsu',{kind:'tauri',entry:'Note.exe',id:'test.native',key});
  fs.copyFileSync(path.join(__dirname,'../native/examples/portable.json'),path.join(app,'quietshift.components.json'));
  const bridge=path.join(root,'bridge');
  require('../quietshift-auto/bootstrap/install.cjs').bridge(app,bridge);
  fs.mkdirSync(path.join(bridge,'runtime'));
  fs.copyFileSync(process.execPath,path.join(bridge,'runtime',path.basename(process.execPath)));
  const config=JSON.parse(fs.readFileSync(path.join(app,'quietshift.auto.json')));
  fs.writeFileSync(path.join(root,'key.pub'),config.publicKey);
  for(const n of [1,2,3,4,5]){
    fs.copyFileSync(path.join(root,'v'+n+'.exe'),path.join(app,'Note.exe'));
    await release(app,'v1.0.'+(n-1),path.join(root,'feed'+n),key);
  }
}
main().catch(e=>{console.error(e);process.exitCode=1;});
