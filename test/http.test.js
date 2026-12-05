import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { openDb } from '../src/db.js';
import { makeServer } from '../server.js';

async function app(t,overrides={}) {
  const db=openDb(),origin='http://localhost:3000';
  const server=makeServer(db,{ORIGIN:origin,...overrides});
  // HTTP sobre pipe local en Windows también funciona con TCP de bucle invertido restringido.
  const pipe=process.platform==='win32'?'\\\\.\\pipe\\sigopagando-'+randomUUID():null;
  if (pipe) server.listen(pipe); else server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(async()=>{await new Promise(resolve=>server.close(resolve));db.close();});
  return function browser() {
    let cookie='';
    return async(path,data,headers={})=>{
      const payload=data===undefined?null:JSON.stringify(data);
      const endpoint=pipe?{socketPath:pipe}:{hostname:'127.0.0.1',port:server.address().port};
      const req=http.request({...endpoint,path,method:payload?'POST':'GET',
        headers:{Host:'localhost:3000',Origin:origin,Cookie:cookie,'Content-Type':'application/json',...headers}});
      const response=once(req,'response');req.end(payload);const [r]=await response;
      if(r.headers['set-cookie'])cookie=r.headers['set-cookie'][0].split(';')[0];
      const chunks=[];for await(const part of r)chunks.push(part);
      const text=Buffer.concat(chunks).toString();
      return {status:r.statusCode,data:r.headers['content-type'].includes('json')?JSON.parse(text):text};
    };
  };
}
test('recorrido HTTP desde la portada hasta escalamiento, autorización revocable y fallo',async t=>{
  const browser=await app(t),a=browser(),b=browser();
  assert.match((await a('/')).data,/SigoPagando-/);assert.equal((await a('/api/state')).data.subs.length,0);
  let state=(await a('/api/import',{})).data;
  assert.deepEqual(state.result,{added:1,duplicates:1});assert.equal(state.subs.length,1);const id=state.subs[0].id;
  state=(await a('/api/advance',{hours:24})).data;assert.equal(state.alerts[0].channel,'correo');
  await a('/api/state');state=(await a('/api/advance',{hours:24})).data;assert.equal(state.alerts[0].channel,'móvil');
  assert.equal((await b('/api/state')).data.subs.length,0);
  assert.equal((await b('/api/act',{kind:'keep',id,cycle:1})).status,404);
  assert.equal((await a('/api/act',{kind:'keep',id,cycle:1},{Origin:'https://example.invalid'})).status,403);
  assert.equal((await a('/api/state',undefined,{Host:'otro.invalid'})).status,403);
  const auth={kind:'authorize',id,cycle:1,when:'en una hora',confirm:true,outcome:'fallo'};
  state=(await a('/api/act',auth)).data;assert.equal(state.orders[0].state,'autorizada');
  state=(await a('/api/act',{kind:'revoke',id,cycle:1})).data;assert.equal(state.orders[0].state,'revocada');
  await a('/api/act',auth);state=(await a('/api/advance',{hours:1})).data;assert.equal(state.orders[0].state,'fallida');
  assert.equal(state.subs[0].status,'activa');assert.equal(state.alerts[0].stage,'failed');
  state=(await a('/api/reset',{purge:true})).data;assert.equal(state.receipts,0);assert.equal(state.orders.length,0);
  state=(await a('/api/import',{})).data;
  state=(await a('/api/act',{...auth,id:state.subs[0].id,outcome:'éxito',when:'ahora'})).data;
  assert.equal(state.subs[0].status,'cancelada');assert.match(state.orders[0].proof,/^SIM-/);
});
test('acciones demo no existen en el modo Gmail; panel privado y sesión requeridos',async t=>{
  const key='a'.repeat(40),browser=await app(t,{APP_MODE:'live',ACCESS_KEY:key}),a=browser(),b=browser();
  assert.equal((await a('/api/state')).status,401);
  assert.equal((await a('/api/login',{key:'errónea'})).status,401);
  assert.equal((await a('/api/login',{key})).data.demo,false);
  for(const path of ['import','advance','reset'])assert.equal((await a('/api/'+path,{})).status,404);
  assert.equal((await b('/api/state')).status,401);
});
