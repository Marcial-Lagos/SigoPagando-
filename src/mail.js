import { createCipheriv, createDecipheriv, randomBytes, createHash } from 'node:crypto';
import { account, atomic, DAY, fail, now } from './db.js';
import { fixture, importMails } from './detect.js';

export const scope='https://www.googleapis.com/auth/gmail.readonly';
const tokenEndpoint='https://oauth2.googleapis.com/token';
const api='https://gmail.googleapis.com/gmail/v1/users/me/messages';
const digest=s=>createHash('sha256').update(s).digest('base64url');
function key(env) {
  const k=Buffer.from(env.TOKEN_KEY||'','base64');
  if (k.length!==32 || !env.GOOGLE_CLIENT_ID || !env.GOOGLE_CLIENT_SECRET) fail('Falta configurar OAuth y la clave de cifrado.',503);
  return k;
}
export function seal(text, k, owner) {
  const iv=randomBytes(12), c=createCipheriv('aes-256-gcm',k,iv);
  c.setAAD(Buffer.from(owner));
  const bytes=Buffer.concat([c.update(text,'utf8'),c.final()]);
  return [iv,c.getAuthTag(),bytes].map(v=>v.toString('base64url')).join('.');
}
export function unseal(blob,k,owner) {
  const [iv,tag,data]=blob.split('.').map(v=>Buffer.from(v,'base64url'));
  const c=createDecipheriv('aes-256-gcm',k,iv); c.setAAD(Buffer.from(owner)); c.setAuthTag(tag);
  return Buffer.concat([c.update(data),c.final()]).toString();
}
function callback(env) { return env.ORIGIN+'/oauth/callback'; }
export function beginOAuth(db,id,env) {
  const k=key(env),state=randomBytes(32).toString('base64url'),verifier=randomBytes(48).toString('base64url');
  db.prepare('UPDATE accounts SET oauth=?,oauthUntil=? WHERE id=?').run(seal(JSON.stringify({state,verifier}),k,id),Date.now()+600000,id);
  const u=new URL('https://accounts.google.com/o/oauth2/v2/auth');
  u.search=new URLSearchParams({client_id:env.GOOGLE_CLIENT_ID,redirect_uri:callback(env),response_type:'code',
    scope,access_type:'offline',prompt:'consent',state,code_challenge:digest(verifier),code_challenge_method:'S256'}).toString();
  return u.href;
}
async function exchange(env,form,fetcher) {
  const r=await fetcher(tokenEndpoint,{method:'POST',redirect:'error',signal:AbortSignal.timeout(15000),
    body:new URLSearchParams({...form,client_id:env.GOOGLE_CLIENT_ID,client_secret:env.GOOGLE_CLIENT_SECRET})});
  const data=await r.json();
  if (!r.ok) throw Object.assign(new Error('No se pudo renovar el permiso de Gmail.'),{revoked:data.error==='invalid_grant'});
  if (data.scope && data.scope.split(' ').some(v=>v!==scope)) fail('Google devolvió permisos distintos del alcance solicitado.',403);
  return data;
}
export async function finishOAuth(db,id,url,env,fetcher=fetch) {
  const a=account(db,id),k=key(env);
  if (!a.oauth || a.oauthUntil<Date.now()) fail('Solicitud OAuth vencida.',403);
  const saved=JSON.parse(unseal(a.oauth,k,id));
  if (saved.state!==url.searchParams.get('state')) fail('Solicitud OAuth inválida.',403);
  // Sustituir el estado por un marcador permite invalidar también intercambios en vuelo.
  const marker=randomBytes(32).toString('hex');
  db.prepare('UPDATE accounts SET oauth=?,oauthUntil=NULL WHERE id=?').run(marker,id);
  const tokens=await exchange(env,{grant_type:'authorization_code',code:url.searchParams.get('code')||'',
    code_verifier:saved.verifier,redirect_uri:callback(env)},fetcher);
  if (!tokens.refresh_token) fail('Gmail no entregó acceso para el escaneo diario.',409);
  db.prepare("UPDATE accounts SET token=?,source='conectado',oauth=NULL,lastScan=NULL WHERE id=? AND oauth=?")
    .run(seal(tokens.refresh_token,k,id),id,marker);
}
function cleanText(payload) {
  const parts=[];
  function visit(p) {
    if (!p || p.filename) return;
    if (p.mimeType==='text/plain' && p.body?.data) parts.push(Buffer.from(p.body.data.slice(0,64000),'base64url').toString('utf8'));
    else for (const child of p.parts||[]) visit(child);
  }
  visit(payload); return parts.join('\n').slice(0,24000);
}
// Los conectores entregan sobres normalizados al detector. Nunca devuelven enlaces accionables.
export const demoMailbox={ async read(){return [fixture,{...fixture}];} };
export const outlookMailbox={ async read(){fail('El conector de Outlook está previsto.',501);} };
export const gmailMailbox={
  async read({a,env,fetcher=fetch}) {
    const token=unseal(a.token,key(env),a.id);
    const access=await exchange(env,{grant_type:'refresh_token',refresh_token:token},fetcher);
    async function get(url) {
      const r=await fetcher(url,{headers:{Authorization:'Bearer '+access.access_token},redirect:'error',signal:AbortSignal.timeout(20000)});
      if (!r.ok) throw Object.assign(new Error('Gmail no está disponible.'),{revoked:r.status===401});
      return r.json();
    }
    const messages=[], since=a.lastScan?Math.floor((a.lastScan-2*DAY)/1000):null;
    const query=(since?'after:'+since:'newer_than:90d')+' {recibo factura receipt invoice renovación renewal suscripción subscription}';
    let pageToken;
    do {
      const u=new URL(api);u.searchParams.set('q',query);u.searchParams.set('maxResults','100');
      if (pageToken) u.searchParams.set('pageToken',pageToken);
      const page=await get(u);
      for (const ref of page.messages||[]) {
        const m=await get(api+'/'+encodeURIComponent(ref.id)+'?format=full');
        const hdr=name=>m.payload.headers.find(h=>h.name.toLowerCase()===name)?.value||'';
        messages.push({from:hdr('from'),subject:hdr('subject'),messageId:hdr('message-id')||m.id,
          received:Number(m.internalDate),body:cleanText(m.payload)||m.snippet||''});
      }
      pageToken=page.nextPageToken;
    } while(pageToken);
    return messages.sort((x,y)=>x.received-y.received);
  }
};
const scanning=new Set();
export async function scan(db,id,env,fetcher=fetch) {
  let a=account(db,id);
  if (scanning.has(id) || (a.clock===null && !a.token)) return;
  scanning.add(id);
  try {
    const demo=a.clock!==null, source=demo?'Demo':'Gmail';
    const mails=demo?(a.loaded?await demoMailbox.read():[]):await gmailMailbox.read({a,env,fetcher});
    if (account(db,id).token!==a.token || (demo && a.loaded!==account(db,id).loaded)) return;
    const result=importMails(db,id,source,mails);
    db.prepare('UPDATE accounts SET lastScan=?,source=? WHERE id=?').run(now(a),demo?'simulado':'conectado',id);
    return result;
  } catch(e) {
    db.prepare('UPDATE accounts SET source=?,token=CASE WHEN ? THEN NULL ELSE token END WHERE id=? AND token IS ?')
      .run(e.revoked?'permiso revocado':'error de lectura',e.revoked?1:0,id,a.token);
    fail(e.revoked?'Permiso revocado. Vuelve a conectar Gmail.':'No se pudo leer Gmail. Revisa la conexión.',409);
  } finally {scanning.delete(id);}
}
export async function disconnect(db,id,env,purge,fetcher=fetch) {
  const a=account(db,id);
  atomic(db,()=>{
    db.prepare("UPDATE accounts SET token=NULL,oauth=NULL,oauthUntil=NULL,source='desconectado',lastScan=NULL,loaded=0 WHERE id=?").run(id);
    if (purge) db.prepare('DELETE FROM subs WHERE owner=?').run(id);
  });
  if (a.token) {
    try {
      const r=await fetcher('https://oauth2.googleapis.com/revoke',{method:'POST',redirect:'error',signal:AbortSignal.timeout(10000),
        body:new URLSearchParams({token:unseal(a.token,key(env),id)})});
      if (!r.ok) throw Error();
    } catch {return {notice:'Acceso local eliminado. Verifica la revocación en los permisos de tu cuenta de Google.'};}
  }
  return {notice:purge?'Datos importados e historial eliminados.':'Correo desconectado.'};
}
