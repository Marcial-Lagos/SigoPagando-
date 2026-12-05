import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { account, createAccount, defaults, openDb } from '../src/db.js';
import { demoMailbox, scan, seal, unseal, disconnect, beginOAuth, finishOAuth, scope } from '../src/mail.js';
import { fixture, importMails } from '../src/detect.js';
import { deliver } from '../src/channels.js';
import { tick } from '../src/engine.js';
function credentials(){return {ORIGIN:'http://localhost:3000',GOOGLE_CLIENT_ID:'test-id',GOOGLE_CLIENT_SECRET:'test-secret',TOKEN_KEY:randomBytes(32).toString('base64')};}
test('OAuth liga estado y PKCE a la cuenta, pide un solo alcance y cifra el refresh token',async t=>{
  const db=openDb(),env=credentials();t.after(()=>db.close());
  const id=createAccount(db,'a',false),other=createAccount(db,'b',false),start=new URL(beginOAuth(db,id,env));
  assert.equal(start.searchParams.get('scope'),scope);assert.equal(start.searchParams.get('code_challenge_method'),'S256');
  const callback=new URL('/oauth/callback',env.ORIGIN);callback.searchParams.set('code','fake');
  await assert.rejects(finishOAuth(db,id,callback,env,()=>assert.fail()),/inválida/);
  callback.searchParams.set('state',start.searchParams.get('state'));
  await assert.rejects(finishOAuth(db,other,callback,env,()=>assert.fail()),/vencida/);
  await finishOAuth(db,id,callback,env,async (url,req)=>{
    assert.ok(req.body.get('code_verifier'));return Response.json({refresh_token:'offline-demo',scope});
  });
  const blob=account(db,id).token;assert.ok(!blob.includes('offline-demo'));
  assert.equal(unseal(blob,Buffer.from(env.TOKEN_KEY,'base64'),id),'offline-demo');
  assert.throws(()=>unseal(blob,Buffer.from(env.TOKEN_KEY,'base64'),other));
  await assert.rejects(finishOAuth(db,id,callback,env,()=>assert.fail()),/vencida/);
});
test('permiso revocado detiene nuevas lecturas y conserva datos hasta borrado explícito',async t=>{
  const db=openDb(),env=credentials();t.after(()=>db.close());
  const id=createAccount(db,'a',false),other=createAccount(db,'b',false);
  for(const who of [id,other])importMails(db,who,'Gmail',[fixture]);
  db.prepare('UPDATE accounts SET token=? WHERE id=?').run(seal('revoked',Buffer.from(env.TOKEN_KEY,'base64'),id),id);
  await assert.rejects(scan(db,id,env,async()=>Response.json({error:'invalid_grant'},{status:400})),/revocado/);
  assert.equal(account(db,id).token,null);assert.equal(account(db,id).source,'permiso revocado');
  await scan(db,id,env,()=>assert.fail());
  assert.equal(db.prepare('SELECT count(*) n FROM subs').get().n,2);
  await disconnect(db,id,env,true,()=>assert.fail());
  assert.deepEqual(db.prepare('SELECT owner FROM receipts').all().map(x=>x.owner),[other]);
});
test('Gmail paginado importa texto sin adjuntos y deduplica relecturas',async t=>{
  const db=openDb(),env=credentials();t.after(()=>db.close());const id=createAccount(db,'a',false);
  db.prepare('UPDATE accounts SET token=? WHERE id=?').run(seal('offline',Buffer.from(env.TOKEN_KEY,'base64'),id),id);
  const fetcher=async u=>{
    const url=new URL(u);
    if(url.hostname==='oauth2.googleapis.com')return Response.json({access_token:'short',scope});
    if(url.pathname.endsWith('/messages'))return Response.json(url.searchParams.has('pageToken')?{messages:[{id:'two'}]}:{nextPageToken:'p2',messages:[{id:'one'}]});
    return Response.json({id:'fixture',internalDate:String(fixture.received),payload:{
      headers:[{name:'From',value:fixture.from},{name:'Subject',value:fixture.subject}],
      parts:[{mimeType:'text/plain',body:{data:Buffer.from(fixture.body).toString('base64url')}},
        {filename:'sensible.txt',mimeType:'text/plain',body:{data:Buffer.from('secreto').toString('base64url')}}]}});
  };
  assert.deepEqual(await scan(db,id,env,fetcher),{added:1,duplicates:1});
  assert.deepEqual(await scan(db,id,env,fetcher),{added:0,duplicates:2});
  assert.equal((await demoMailbox.read()).length,2);
});
test('desconectar mientras Gmail lee impide reimportar los mensajes en vuelo',async t=>{
  const db=openDb(),env=credentials();t.after(()=>db.close());const id=createAccount(db,'a',false);
  db.prepare('UPDATE accounts SET token=? WHERE id=?').run(seal('offline',Buffer.from(env.TOKEN_KEY,'base64'),id),id);
  let resume,started;const gate=new Promise(r=>{resume=r;}),reading=new Promise(r=>{started=r;});
  const read=scan(db,id,env,async url=>{
    if(String(url).includes('oauth2.googleapis'))return Response.json({access_token:'fake'});
    started();await gate;return Response.json({messages:[]});
  });
  await reading;await disconnect(db,id,env,true,async()=>new Response(''));resume();await read;
  assert.equal(account(db,id).source,'desconectado');assert.equal(account(db,id).lastScan,null);
});
test('adaptadores reales con transporte de prueba envían texto discreto, sin repetición',async t=>{
  const db=openDb(),env={...credentials(),DELIVERY_MODE:'real',RESEND_API_KEY:'test',ALERT_FROM:'a@example.test',ALERT_TO:'b@example.test',NTFY_TOKEN:'test',NTFY_TOPIC:'tema-privado-ficticio'};
  t.after(()=>db.close());const id=createAccount(db,'a',false);
  importMails(db,id,'Gmail',[{...fixture,body:fixture.body.replace(/Cancelar antes de:.*/,'')}]);tick(db,id);
  const requests=[];const transport=async(url,options)=>{requests.push({url,options});return new Response('');};
  await deliver(db,id,env,transport);
  const sub=db.prepare('SELECT id FROM subs').get().id;
  db.prepare("INSERT INTO alerts VALUES('test',?,1,'second','móvil',1,'en cola')").run(sub);
  await Promise.all([deliver(db,id,env,transport),deliver(db,id,env,transport)]);
  assert.deepEqual(requests.map(r=>new URL(r.url).hostname),['api.resend.com','ntfy.sh']);
  for(const r of requests)assert.doesNotMatch(r.options.body,/Luma|12990|cancelar|CLP/);
  assert.equal(db.prepare("SELECT count(*) n FROM alerts WHERE state='aceptado'").get().n,2);
});
