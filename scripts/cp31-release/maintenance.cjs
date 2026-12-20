'use strict';
// Administration-only listener for an expressly selected isolated staging service.
// No project state is loaded, written, initialized or repaired by this process.
const http=require('node:http');
const assert=require('node:assert/strict');
function createServer(env=process.env) {
  assert.equal(env.CP31_RELEASE_MAINTENANCE,'1','Modo administrativo exige CP31_RELEASE_MAINTENANCE=1');
  return http.createServer((req,res)=>{
    const ok=req.method==='GET'&&req.url==='/health';
    res.writeHead(ok?200:503,{'content-type':'application/json','cache-control':'no-store','retry-after':'60'});
    res.end(JSON.stringify({status:'MAINTENANCE',readyForTraffic:false}));
  });
}
if(require.main===module){
  try{
    const port=Number(process.env.PORT??3000);
    assert.ok(Number.isInteger(port)&&port>=1&&port<=65535,'PORT inválida');
    createServer().listen(port,'0.0.0.0',()=>console.log('CP31 MANUTENCAO: somente administração; API indisponível.'));
  }catch(e){console.error(e.message);process.exitCode=1;}
}
module.exports={createServer};
