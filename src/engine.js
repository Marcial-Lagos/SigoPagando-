import { randomUUID } from 'node:crypto';
import { account, atomic, DAY, defaults, fail, HOUR, now, owned } from './db.js';
import { instant, validAmount } from './detect.js';

export const stages = {
  first:'Primer aviso', second:'Seguimiento sin respuesta', final:'Último aviso con margen',
  expired:'Plazo vencido', unknown:'Plazo desconocido', failed:'Cancelación fallida',
  pending:'Cancelación pendiente', confirmed:'Cancelación confirmada'
};
const hourFormats=new Map();
function localHour(at, zone) {
  if (!hourFormats.has(zone)) hourFormats.set(zone,new Intl.DateTimeFormat('en-GB',{timeZone:zone,hour:'2-digit',hourCycle:'h23'}));
  return Number(hourFormats.get(zone).format(at));
}
function inWindow(at,p) { const h=localHour(at,p.zone); return h>=p.start && h<p.end; }
// Adelanta una alerta a una franja permitida si esperar a la siguiente perdería margen.
function earlierWindow(at,p) {
  let t=at;
  for (let k=0;k<100 && !inWindow(t,p);k++) t-=15*60000;
  return t;
}
export function preferences(db, owner, p) {
  if (!['insistente','selectiva','simple'].includes(p.intensity) || typeof p.email!=='boolean' || typeof p.mobile!=='boolean' ||
    !(p.email||p.mobile) || !Number.isInteger(p.start) || !Number.isInteger(p.end) || p.start<0 || p.end>24 || p.start>=p.end ||
    typeof p.zone!=='string' || p.zone.length>80 || !/^[A-Z]{3}$/.test(p.currency) || !Number.isFinite(p.threshold) || p.threshold<=0)
    fail('Revisa los canales, la intensidad, el umbral y el horario.');
  try { localHour(Date.now(),p.zone); } catch { fail('Zona horaria desconocida.'); }
  db.prepare('UPDATE accounts SET prefs=? WHERE id=?').run(JSON.stringify(Object.fromEntries(Object.keys(defaults).map(k=>[k,p[k]]))),owner);
}
function enqueue(db,s,stage,at,p,alternate=false) {
  const channel=(!p.email || (alternate && p.mobile))?'móvil':'correo';
  db.prepare(`INSERT OR IGNORE INTO alerts(id,sub,cycle,stage,channel,at,state) VALUES(?,?,?,?,?,?,'en cola')`)
    .run(randomUUID(),s.id,s.cycle,stage,channel,at);
}
function schedule(db,s,t,p) {
  if (s.status!=='activa' || s.decision) return;
  const sent = new Set(db.prepare('SELECT stage FROM alerts WHERE sub=? AND cycle=?').all(s.id,s.cycle).map(r=>r.stage));
  if (s.deadline!==null && t>=s.deadline) { enqueue(db,s,'expired',t,p); return; }
  if (s.snooze!==null) {
    if (t>=s.snooze) {
      enqueue(db,s,'snooze-'+s.snooze,t,p);
      db.prepare('UPDATE subs SET snooze=NULL WHERE id=?').run(s.id);
    }
    return;
  }
  const intensive=p.intensity==='insistente' || (p.intensity==='selectiva' &&
    (s.unknown || (s.currency===p.currency && s.amount!==null && Number(s.amount)>=p.threshold)));
  const last=s.deadline===null?null:earlierWindow(s.deadline-2*HOUR,p);
  const first=Math.min(s.charge===null?Infinity:earlierWindow(s.charge-3*DAY,p),last===null?Infinity:earlierWindow(last-2*DAY,p));
  const latest=db.prepare('SELECT at FROM alerts WHERE sub=? AND cycle=? ORDER BY at DESC LIMIT 1').get(s.id,s.cycle);
  if (s.deadline===null && !sent.has('unknown')) { enqueue(db,s,'unknown',t,p); return; }
  if (!inWindow(t,p) && !(last!==null && t>=last)) return;
  if (s.deadline===null) {
    if (intensive && latest && t>=latest.at+DAY && !sent.has('second')) enqueue(db,s,'second',t,p,true);
    return;
  }
  if (t>=last) { if (intensive || !latest) enqueue(db,s,'final',t,p); return; }
  if (t<first) return;
  if (!sent.has('first')) { enqueue(db,s,'first',t,p); return; }
  const firstSent=db.prepare("SELECT at FROM alerts WHERE sub=? AND cycle=? AND stage='first'").get(s.id,s.cycle);
  if (intensive && t>=firstSent.at+DAY && !sent.has('second')) enqueue(db,s,'second',t,p,true);
}
function suppressQueued(db,s) {
  db.prepare("UPDATE alerts SET state='suprimido' WHERE sub=? AND cycle=? AND state='en cola'").run(s.id,s.cycle);
}
function revokeOpen(db,s) {
  db.prepare("UPDATE orders SET state='revocada' WHERE sub=? AND state='autorizada'").run(s.id);
}
function checked(db,owner,id,cycle) {
  const s=owned(db,owner,id);
  if (s.cycle!==cycle) fail('El ciclo cambió. Actualiza el panel.',409);
  return s;
}
export function act(db,owner,id,input) {
  return atomic(db,()=>{
    const a=account(db,owner), t=now(a), s=checked(db,owner,id,input.cycle);
    if (s.status!=='activa') fail('El servicio ya no admite esa acción.',409);
    const order=db.prepare("SELECT * FROM orders WHERE sub=? AND cycle=? AND state!='revocada'").get(id,s.cycle);
    if (input.kind==='revoke') {
      if (order?.state!=='autorizada') fail('La orden ya no se puede revocar.',409);
      revokeOpen(db,s);
      db.prepare('UPDATE subs SET decision=NULL WHERE id=?').run(id);
      return;
    }
    if (order) fail('Revisa la orden existente antes de decidir.',409);
    if (input.kind==='keep') {
      db.prepare("UPDATE subs SET decision='mantener',snooze=NULL WHERE id=?").run(id);
    } else if (input.kind==='snooze') {
      let due=t+2*HOUR;
      if (s.deadline!==null && due>=s.deadline) {
        if (t>=s.deadline) fail('El plazo ya venció.',409);
        const earlier=Math.max(t,Math.min(s.deadline-30*60000,t+Math.floor((s.deadline-t)/2)));
        if (!input.earlier) fail('Dos horas superan el plazo. Puedes recibirlo antes.',409,{ earlier });
        due=earlier;
      }
      db.prepare('UPDATE subs SET snooze=?,decision=NULL WHERE id=?').run(due,id);
    } else if (input.kind==='authorize') {
      if (s.source!=='Demo' || a.clock===null) fail('Gestiona la baja desde la cuenta oficial del proveedor.',409);
      if (input.confirm!==true || !['éxito','fallo','pendiente'].includes(input.outcome)) fail('Debes autorizar esta orden expresamente.');
      const at=input.when==='ahora'?t:input.when==='en una hora'?t+HOUR:null;
      if (at===null || (s.deadline!==null && at>=s.deadline)) fail('La orden debe ejecutarse antes del plazo.');
      db.prepare("INSERT INTO orders(id,sub,cycle,at,outcome,state) VALUES(?,?,?,?,?,'autorizada')")
        .run(randomUUID(),id,s.cycle,at,input.outcome);
      db.prepare("UPDATE subs SET decision='orden',snooze=NULL WHERE id=?").run(id);
    } else fail('Acción desconocida.');
    suppressQueued(db,s);
  });
}
// El proveedor ficticio tiene su propio comprobante consultable por orden y servicio.
export const simulatedProvider = {
  execute(db,order) {
    if (order.outcome!=='éxito') return null;
    const ticket='SIM-'+randomUUID();
    db.prepare('INSERT INTO confirmations VALUES(?,?,?)').run(ticket,order.id,order.sub);
    return ticket;
  },
  verify(db,order,ticket) {
    return !!db.prepare('SELECT 1 FROM confirmations WHERE ticket=? AND orderId=? AND sub=?').get(ticket,order.id,order.sub);
  }
};
export function tick(db,owner,provider=simulatedProvider) {
  return atomic(db,()=>{
    const a=account(db,owner),t=now(a),p=JSON.parse(a.prefs);
    const due=db.prepare(`SELECT o.* FROM orders o JOIN subs s ON s.id=o.sub WHERE s.owner=?
      AND o.cycle=s.cycle AND o.state='autorizada' AND o.at<=? AND s.decision='orden' AND s.source='Demo' AND s.status='activa'`).all(owner,t);
    for (const o of due) {
      const s=owned(db,owner,o.sub);
      let proof=null,state='fallida';
      if (a.clock!==null && (s.deadline===null || t<s.deadline)) {
        proof=provider.execute(db,o);
        if (proof && provider.verify(db,o,proof)) state='confirmada';
        else if (o.outcome==='pendiente' || proof) state='pendiente';
      }
      db.prepare('UPDATE orders SET attempted=?,state=?,proof=? WHERE id=?').run(t,state,state==='confirmada'?proof:null,o.id);
      if (state==='confirmada') db.prepare("UPDATE subs SET status='cancelada' WHERE id=?").run(s.id);
      enqueue(db,s,state==='confirmada'?'confirmed':state==='pendiente'?'pending':'failed',t,p);
    }
    for (const s of db.prepare('SELECT * FROM subs WHERE owner=?').all(owner)) schedule(db,s,t,p);
  });
}
export function edit(db,owner,id,input) {
  return atomic(db,()=>{
    const s=checked(db,owner,id,input.cycle);
    if (!input.name?.trim() || input.name.length>90 || !['','mensual','semanal','anual'].includes(input.freq) ||
      (input.currency && !/^[A-Z]{3}$/.test(input.currency))) fail('Revisa el nombre, moneda y frecuencia.');
    function date(key,cert) {
      if (!['confirmada','estimada','desconocida'].includes(input[cert])) fail('Certeza inválida.');
      if (input[cert]==='desconocida') return null;
      const n=instant(input[key]); if (n===null) fail('Usa fecha ISO con hora y zona, por ejemplo 2027-01-14T12:00:00-03:00.');
      return n;
    }
    const charge=date('charge','certainty'),deadline=date('deadline','limitCert');
    if (charge!==null && deadline!==null && deadline>charge) fail('El plazo de este ciclo debe ser anterior o igual al cobro.');
    const changed=charge!==s.charge || deadline!==s.deadline;
    if (changed) {revokeOpen(db,s);suppressQueued(db,s);}
    const pending=db.prepare("SELECT 1 FROM orders WHERE sub=? AND cycle=? AND attempted IS NOT NULL").get(id,s.cycle);
    db.prepare(`UPDATE subs SET name=?,amount=?,currency=?,freq=?,unknown=?,charge=?,certainty=?,deadline=?,limitCert=?,
      edited=1,decision=CASE WHEN ? THEN NULL ELSE decision END,snooze=CASE WHEN ? THEN NULL ELSE snooze END WHERE id=?`)
      .run(input.name.trim(),validAmount(input.amount),input.currency||null,input.freq||null,input.unknown?1:0,charge,input.certainty,deadline,input.limitCert,
        +(changed && s.decision==='orden' && !pending),+changed,id);
  });
}
