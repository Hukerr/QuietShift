'use strict';
// Stable, installed entry. Neither feed can replace this file or its trust root.
const diagnostics=require('./diagnostics/index.cjs');
const {openAuto,inspect,refreshSDK}=require('./bootstrap/loader.cjs');
const {status:sdkStatus}=require('./bootstrap/install.cjs');
const {readBase}=require('./runtime.cjs');

if (require.main===module) {
  const args=process.argv.slice(2);
  if (args[0]==='native' || args[0]==='sdk') {
    Promise.resolve().then(()=>{
      if(args[0]==='native' && args.length===2) return inspect(__dirname,args[1]);
      if(args[0]==='native' && args.length===3 && args[2]==='--stdin') return (async()=>{
        const parts=[];
        let n=0;
        for await(const chunk of process.stdin) {
          n+=chunk.length;
          if(n>16777216) throw Error('Application manifest too large');
          parts.push(chunk);
        }
        return inspect(__dirname,args[1],{manifest:Buffer.concat(parts,n)});
      })();
      if(args[0]==='sdk' && args.length===1) return sdkStatus(__dirname);
      if(args[0]==='sdk' && args.length===2 && args[1]==='check') return refreshSDK(__dirname);
      throw Error('Use sdk [check] or native v1.2.3 [--stdin]');
    }).then(result=>console.log(JSON.stringify(result)),error=>{
      console.error(error.message);
      process.exitCode=1;
    });
  } else if (['logs','report','preview'].includes(args[0])) {
    diagnostics.command(__dirname,args).then(result=>console.log(JSON.stringify(result,null,2)),
      e=>{console.error(e.message);process.exitCode=1;});
  } else {
    openAuto(__dirname,{runtime:args[0],onDiagnostic:({record,file})=>{
      console.error('QuietShift',record.stage,record.summary,file||'无法保存诊断日志');
    }}).catch(()=>{process.exitCode=1;});
  }
}
module.exports = {openAuto,readBase,inspect,sdkStatus,refreshSDK};
