import http from 'node:http';
import { readFileSync } from 'node:fs';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { account, createAccount, DAY, fail, HOUR, now, openDb, START } from './src/db.js';
import { act, edit, preferences, stages, tick } from './src/engine.js';
import { beginOAuth, disconnect, finishOAuth, scan } from './src/mail.js';
import { deliver } from './src/channels.js';

const hash=text=>createHash('sha256').update(text).digest('hex');
const assets=new Map(Object.entries({'/':['index.html','text/html'],'/app.js':['app.js','text/javascript'],'/style.css':['style.css','text/css']})
  .map(([url,[name,mime]])=>[url,[readFileSync(new URL('./public/'+name,import.meta.url)),mime]]));
export function makeServer(db,env) {
  const demo=env.APP_MODE!=='live', origin=new URL(env.ORIGIN);
  if (!demo && (!env.ACCESS_KEY || env.ACCESS_KEY.length<32)) throw Error('Configura ACCESS_KEY de al menos 32 caracteres.');
  const running=new Set();
  const passes=new Map();
  function session(req) {
    const raw=(req.headers.cookie||'').match(/(?:^|;\s*)sp_session=([a-f0-9]{64})(?:;|$)/)?.[1];
    return raw?db.prepare('SELECT * FROM accounts WHERE session=? AND (clock IS NOT NULL)=?').get(hash(raw),+demo):null;
  }
  function issue(res) {
    const raw=randomBytes(32).toString('hex');
    let id;
    if (!demo && account(db,'local')) {
      db.prepare('UPDATE accounts SET session=? WHERE id=?').run(hash(raw),'local'); id='local';
    } else id=createAccount(db,hash(raw),demo,demo?undefined:'local');
    res.setHeader('Set-Cookie','sp_session='+raw+'; HttpOnly; SameSite=Lax; Path=/; Max-Age=2592000'+(origin.protocol==='https:'?'; Secure':''));
    return account(db,id);
  }
  function view(id) {
    const a=account(db,id);
    const subs=db.prepare("SELECT * FROM subs WHERE owner=? AND status!='observación' ORDER BY charge IS NULL,charge,name").all(id).map(({owner,vendor,...s})=>s);
    const history=table=>db.prepare('SELECT n.*,s.name FROM '+table+' n JOIN subs s ON n.sub=s.id WHERE s.owner=? ORDER BY n.at DESC,n.rowid DESC LIMIT 150').all(id);
    return {demo,clock:now(a),prefs:JSON.parse(a.prefs),loaded:!!a.loaded,source:a.source,lastScan:a.lastScan,
      gmailReady:!demo && !!(env.TOKEN_KEY && env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET),delivery:demo?'simulado':env.DELIVERY_MODE||'simulado',
      subs,alerts:history('alerts').map(r=>({...r,label:stages[r.stage]||'Recordatorio pospuesto'})),orders:history('orders'),
      receipts:db.prepare('SELECT count(*) AS n FROM receipts WHERE owner=?').get(id).n};
  }
  function json(res,status,body) {res.writeHead(status,{'Content-Type':'application/json; charset=utf-8'});res.end(JSON.stringify(body));}
  async function body(req) {
    if (req.headers['content-type']?.split(';')[0]!=='application/json') fail('Formato no admitido.',415);
    let size=0;const chunks=[];
    for await(const chunk of req) {size+=chunk.length;if(size>16000) fail('Solicitud demasiado grande.',413);chunks.push(chunk);}
    try {const value=JSON.parse(Buffer.concat(chunks));if(!value || Array.isArray(value) || typeof value!=='object') throw Error();return value;}
    catch {fail('JSON inválido.');}
  }
  async function scanIfDue(id) {
    const a=account(db,id);
    if ((a.clock!==null || a.token) && (a.lastScan===null || now(a)-a.lastScan>=DAY)) await scan(db,id,env);
  }
  const server=http.createServer(async(req,res)=>{
    res.setHeader('Cache-Control','no-store');
    res.setHeader('Referrer-Policy','no-referrer');res.setHeader('X-Content-Type-Options','nosniff');
    res.setHeader('Content-Security-Policy',"default-src 'self'; script-src 'self'; style-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
    try {
      if (req.headers.host!==origin.host) fail('Host no permitido.',403);
      const url=new URL(req.url,origin),path=url.pathname;
      if (req.method==='GET' && assets.has(path)) {
        const [data,mime]=assets.get(path);res.writeHead(200,{'Content-Type':mime+'; charset=utf-8'});res.end(data);return;
      }
      let a=session(req);
      if (req.method==='GET' && path==='/api/state') {
        if (!a && demo) a=issue(res);
        if (!a) fail('Ingresa con tu clave local.',401);
        return json(res,200,view(a.id));
      }
      if (!demo && req.method==='GET' && path==='/oauth/callback' && a) {
        await finishOAuth(db,a.id,url,env);res.writeHead(303,{Location:'/'});res.end();return;
      }
      if (req.method!=='POST' || !path.startsWith('/api/')) fail('Ruta inexistente.',404);
      if (req.headers.origin!==origin.origin) fail('Origen no autorizado.',403);
      const input=await body(req);
      if (!demo && path==='/api/login') {
        const ip=req.socket.remoteAddress,t=Date.now(),limit=passes.get(ip);
        if (limit && limit.until>t && limit.count>=8) fail('Espera unos minutos para volver a intentar.',429);
        if (typeof input.key!=='string' || !timingSafeEqual(Buffer.from(hash(input.key)),Buffer.from(hash(env.ACCESS_KEY)))) {
          passes.set(ip,{count:limit?.until>t?limit.count+1:1,until:limit?.until>t?limit.until:t+600000});fail('Clave inválida.',401);
        }
        passes.delete(ip);a=issue(res);return json(res,200,view(a.id));
      }
      if (!a) fail('Sesión requerida.',401);
      const id=a.id;
      let result={};
      if (path==='/api/import' && demo) {
        db.prepare('UPDATE accounts SET loaded=1 WHERE id=?').run(id);result=await scan(db,id,env);
      } else if (path==='/api/advance' && demo) {
        if (![1,2,24].includes(input.hours)) fail('Avance inválido.');
        db.prepare('UPDATE accounts SET clock=clock+? WHERE id=?').run(input.hours*HOUR,id);
        await scanIfDue(id);
      } else if (path==='/api/act') act(db,id,input.id,input);
      else if (path==='/api/edit') edit(db,id,input.id,input);
      else if (path==='/api/prefs') preferences(db,id,input);
      else if (path==='/api/oauth' && !demo) return json(res,200,{url:beginOAuth(db,id,env)});
      else if (path==='/api/scan') result=await scan(db,id,env);
      else if (path==='/api/reset' && demo && input.purge===true) {
        await disconnect(db,id,env,true);
        db.prepare('UPDATE accounts SET clock=? WHERE id=?').run(START,id);
      } else if (path==='/api/disconnect') result=await disconnect(db,id,env,input.purge===true);
      else fail('Operación inexistente.',404);
      tick(db,id);await deliver(db,id,env);
      json(res,200,{...view(id),result});
    } catch(err) {json(res,err.status||500,{error:err.status?err.message:'No se pudo completar la operación.',earlier:err.earlier});}
  });
  // Relojes independientes. Una lectura lenta de Gmail jamás bloquea el bucle de avisos.
  function startJob(tag,ms,fn) {
    const timer=setInterval(async()=>{
      if(running.has(tag))return;running.add(tag);
      try {for(const {id} of db.prepare('SELECT id FROM accounts WHERE (clock IS NOT NULL)=?').all(+demo)) {
        try {await fn(id);} catch { /* El estado de lectura/entrega se consulta en el panel. */ }
      }} finally {running.delete(tag);}
    },ms);timer.unref();return timer;
  }
  const timers=[startJob('mail',60000,scanIfDue),startJob('alerts',15000,async id=>{tick(db,id);await deliver(db,id,env);})];
  server.once('close',()=>timers.forEach(clearInterval));
  return server;
}
if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  const port=Number(process.env.PORT||3000);
  const env={...process.env,ORIGIN:process.env.ORIGIN||'http://localhost:'+port};
  if (!['demo','live'].includes(env.APP_MODE||'demo')) throw Error('APP_MODE inválido.');
  const db=openDb(env.DB_PATH||'data/'+(env.APP_MODE==='live'?'live':'demo')+'.sqlite');
  const server=makeServer(db,env);
  server.listen(port,env.BIND_HOST||'127.0.0.1',()=>console.log('SigoPagando- · '+env.ORIGIN));
}
