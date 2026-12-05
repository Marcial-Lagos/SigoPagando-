import { account } from './db.js';

const privateText='Hay novedades en SigoPagando-. Abre tu panel privado.';
export const channels={
  correo:async(e,id,request)=>{
    if (!e.RESEND_API_KEY || !e.ALERT_FROM || !e.ALERT_TO) throw Error('Configuración incompleta');
    return request('https://api.resend.com/emails',{method:'POST',headers:{Authorization:'Bearer '+e.RESEND_API_KEY,
      'Content-Type':'application/json','Idempotency-Key':id},body:JSON.stringify({from:e.ALERT_FROM,to:[e.ALERT_TO],
      subject:'Revisa tu panel privado',text:privateText+' '+e.ORIGIN})});
  },
  móvil:async(e,id,request)=>{
    if (!e.NTFY_TOPIC || !/^[a-zA-Z0-9_-]{10,100}$/.test(e.NTFY_TOPIC) || !e.NTFY_TOKEN) throw Error('Configuración incompleta');
    return request('https://ntfy.sh/'+e.NTFY_TOPIC,{method:'POST',headers:{Authorization:'Bearer '+e.NTFY_TOKEN,
      Click:e.ORIGIN},body:privateText});
  }
};
export async function deliver(db,owner,env,request=fetch) {
  const simulated=account(db,owner).clock!==null || env.DELIVERY_MODE!=='real';
  const rows=db.prepare("SELECT n.* FROM alerts n JOIN subs s ON n.sub=s.id WHERE s.owner=? AND n.state='en cola' ORDER BY n.at").all(owner);
  for (const row of rows) {
    const claimed=db.prepare("UPDATE alerts SET state=? WHERE id=? AND state='en cola'").run(simulated?'simulado':'enviando',row.id);
    if (simulated || !claimed.changes) continue;
    let state='entrega incierta';
    try {
      const response=await channels[row.channel](env,row.id,(url,options)=>request(url,{...options,redirect:'error',signal:AbortSignal.timeout(10000)}));
      state=response.ok?'aceptado':'falló el envío';
    } catch { /* Un timeout no prueba que el proveedor haya descartado la entrega. */ }
    db.prepare('UPDATE alerts SET state=? WHERE id=?').run(state,row.id);
  }
}
