'use strict';
const { openStudio }=require('../server.cjs');
const { requests }=require('./requests.cjs');

async function run(root,id) {
  const server=await openStudio({root});
  const s=server.store;
  const original=s.log.bind(s);
  s.log=(project,action,...rest)=>{
    original(project,action,...rest);
    // The signed file exists and the INSERTs have completed, but COMMIT has not.
    if (action==='发布' && project===id && s.latest(id).version===2) process.exit(72);
  };
  await requests(server).release(id,2,'app.py',{'app.py':'print("incomplete")'});
  throw Error('Unexpected commit');
}
run(...process.argv.slice(2)).catch(error=>{console.error(error);process.exit(1);});
