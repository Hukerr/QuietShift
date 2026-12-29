'use strict';
// Read only the bytes named by the SDK-validated manifest. No dynamic imports,
// application callbacks, package managers, Python interpreters or native launches.
const path=require('node:path').posix;
const {isBuiltin}=require('node:module');
const {ensure}=require('./common.cjs');
const target=process.platform+'-'+process.arch;
function binary(raw) {
  const win=process.platform==='win32';
  const machine=({x64:win?0x8664:62,arm64:win?0xaa64:183,ia32:win?0x14c:3})[process.arch];
  if (win) {
    const pe=raw.length>=64?raw.readUInt32LE(60):0;
    ensure(raw[0]===77 && raw[1]===90 && pe>=64 && pe+24<=raw.length &&
      raw.readUInt32LE(pe)===0x4550 && raw.readUInt16LE(pe+4)===machine &&
      (raw.readUInt16LE(pe+22)&0x2002)===2,'Tauri 需要兼容 '+target+' 的 PE 可执行文件');
  } else if(process.platform==='linux') {
    ensure(raw.length>=52 && raw.readUInt32BE(0)===0x7f454c46 && raw[5]===1 &&
      raw.readUInt16LE(18)===machine,'Tauri 需要兼容 '+target+' 的 ELF 文件');
  } else ensure(false,'此平台尚无 Tauri 可执行文件检查器');
}
function inspect(doc,reader,assemble) {
  const files=new Set(doc.entries.map(([name])=>name));
  const warnings=new Set(), dependencies=new Set();
  const kind=doc.framework||'electron';
  const entry=doc.entry||doc.main;
  const sdk=kind==='electron'?'quietshift-electron':'quietshift-native';
  const meta=require(sdk+'/package.json');
  const version=kind==='electron'?'0.6.0':'0.7.0';
  ensure(meta.version===version && require('quietshift/package.json').version==='0.6.0','SDK 版本不匹配，请重新安装 Studio');
  function reference(name,src,mode) {
    if(!src || src.startsWith('#') || src.startsWith('data:')) return;
    if(mode==='js' && !src.startsWith('.')) {
      if(!isBuiltin(src) && src!=='electron') warnings.add('需由运行环境提供模块 '+src.slice(0,80));
      return;
    }
    if (/^(?:[a-z]+:|\/\/)/i.test(src)) {warnings.add('外部资源需在运行环境另行验证');return;}
    let relative=src.split(/[?#]/)[0];
    try {relative=decodeURIComponent(relative);} catch {ensure(false,'依赖路径编码错误');}
    const file=path.join(path.dirname(name),relative);
    const options=mode==='js'?['','.js','.json','/index.js','/index.json']:[''];
    const found=options.map(ext=>file+ext).find(p=>files.has(p));
    ensure(found,'缺少本地依赖 '+file.slice(0,130));
    dependencies.add(found);
  }
  let total=0;
  for(const [name,spec] of doc.entries) {
    if(kind==='tauri' && name!==entry) continue;
    if(kind==='python' && !name.endsWith('.py'))continue;
    if(kind==='electron' && !/\.(?:html|css|c?js|mjs)$/i.test(name))continue;
    if(kind!=='tauri' && typeof spec!=='string' && (spec.size>4194304 || total+spec.size>16777216)) {
      ensure(name!==entry,'入口脚本过大，单个入口最多 4 MiB');
      warnings.add('部分脚本超过静态扫描预算，仅验证完整性');continue;
    }
    let raw;
    if(typeof spec==='string') raw=Buffer.from(spec,'base64');
    else {
      let size=0;
      const parts=[];
      assemble(spec,reader,b=>{ if(kind!=='tauri'||size<1048576)parts.push(b);size+=b.length; });
      raw=Buffer.concat(parts);
    }
    if(kind==='tauri') {binary(raw);continue;}
    total+=raw.length;
    const text=new TextDecoder('utf8',{fatal:true}).decode(raw);
    if(name===entry)ensure(text.trim().length && !text.includes('\0'),'入口不能为空或包含 NUL');
    if (kind==='python') {
      for(const m of text.matchAll(/^\s*from\s+(\.+)([\w.]+)\s+import\s+/gm)) {
        const base=path.join(path.dirname(name),'../'.repeat(m[1].length-1),m[2].replaceAll('.','/'));
        const found=[base+'.py',base+'/__init__.py'].find(f=>files.has(f));
        ensure(found,'缺少 Python 相对依赖 '+base.slice(0,100));
        dependencies.add(found);
      }
    } else if(name.endsWith('.html')) {
      for(const m of text.replace(/<!--[\s\S]*?-->/g,'').matchAll(/<(?:script|link|img|source)\b[^>]*?\s(?:src|href)\s*=\s*["']([^"']+)["']/gi))
        reference(name,m[1],'html');
    } else if(name.endsWith('.css')) {
      for(const m of text.matchAll(/url\(\s*["']?([^"'\s)]+)["']?\s*\)/gi)) reference(name,m[1],'css');
    } else if(name===entry || name==='quietshift-hooks.js') {
      for(const m of text.matchAll(/(?:\brequire\s*\(\s*|\bfrom\s+|\bimport\s*\(\s*)['"]([^'"\r\n]+)['"]/g))
        reference(name,m[1],'js');
    }
  }
  const runtime={python:'客户端需安装兼容的 Python、Tk 及应用依赖',tauri:'客户端需有兼容的系统 WebView 和原生库',electron:'客户端需使用 Electron 38 或更高版本'}[kind];
  return {target:kind==='electron'?'Electron':target,sdk:sdk+' '+meta.version,runtime,dependencies:[...dependencies],warnings:[...warnings].slice(0,12)};
}
module.exports={inspect};
