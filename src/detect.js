import { createHash, randomUUID } from 'node:crypto';
import { atomic, DAY, fail } from './db.js';

// Solo una hora con desplazamiento explícito identifica un instante. Evita la zona del servidor.
export function instant(input) {
  if (typeof input !== 'string' || !/^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{3})?)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/.test(input)) return null;
  const [year, month, day] = input.slice(0,10).split('-').map(Number);
  const date = new Date(Date.UTC(year,month-1,day));
  if (date.getUTCMonth() !== month-1 || date.getUTCDate() !== day) return null;
  const value = Date.parse(input);
  return Number.isFinite(value) ? value : null;
}
function field(text, label) {
  return text.match(new RegExp('^(?:'+label+')\\s*:\\s*([^\\r\\n]+)$','im'))?.[1].trim();
}
export const fixture = { from:'Luma Studio <facturas@luma.example>', subject:'Recibo mensual de Luma Studio',
  received: Date.parse('2027-01-09T15:00:00Z'), body:`Servicio: Luma Studio
Recibo: LS-270109
Total: CLP 12990
Frecuencia: mensual
Próximo cobro: 2027-01-14T12:00:00-03:00
Cancelar antes de: 2027-01-13T15:00:00-03:00` };
export function parseMail(m) {
  const body = m.body.slice(0,24000).replace(/\r/g,'');
  const text = m.subject+'\n'+body;
  if (!/recibo|receipt|factura|invoice|renovaci[oó]n|renueva|renewal|suscripci[oó]n|subscription/i.test(text)) return null;
  const domain = m.from.match(/@([a-z0-9.-]+\.[a-z]{2,})(?:>|\s|$)/i)?.[1]?.toLowerCase();
  if (!domain) return null;
  const plan = field(body,'servicio|service|plan');
  const name = (plan || domain).slice(0,90);
  const freq = /\b(mensual|monthly)\b/i.test(text) ? 'mensual' : /\b(anual|annual|yearly)\b/i.test(text) ? 'anual' : /\b(semanal|weekly)\b/i.test(text) ? 'semanal' : null;
  const price = field(body,'total(?: pagado)?|amount(?: paid)?|importe')?.match(/^(?:([A-Z]{3})\s+(\d+(?:\.\d{1,2})?)|(\d+(?:\.\d{1,2})?)\s+([A-Z]{3}))$/);
  const charge = instant(field(body,'próximo cobro|next (?:charge|billing date)|renovación'));
  const deadline = instant(field(body,'cancelar antes de|cancel (?:by|before)'));
  const ref = field(body,'recibo|factura|invoice(?: number)?|receipt(?: number)?');
  const key = domain+'|'+name.toLowerCase();
  const datedCopy = charge!==null || deadline!==null ? [m.subject,body.trim().replace(/\s+/g,' ')].join('|') : null;
  const evidence = ref || datedCopy || m.messageId || [m.subject,body.trim().replace(/\s+/g,' '),m.received].join('|');
  const fingerprint = createHash('sha256').update(key+'|'+evidence).digest('hex');
  return { vendor:key,name,amount:price?.[2]??price?.[3]??null,currency:price?.[1]??price?.[4]??null,freq,
    charge,deadline,fingerprint, recurring:!!(freq || charge || /suscripci[oó]n|subscription|renewal|renovaci[oó]n/i.test(text)) };
}

export function importMails(db, owner, source, messages) {
  return atomic(db, () => {
    let added=0, duplicates=0;
    for (const m of messages) {
      const p=parseMail(m);
      if (!p) continue;
      if (db.prepare('SELECT 1 FROM receipts WHERE owner=? AND source=? AND fingerprint=?').get(owner,source,p.fingerprint)) { duplicates++; continue; }
      let s=db.prepare('SELECT * FROM subs WHERE owner=? AND source=? AND vendor=?').get(owner,source,p.vendor);
      if (!s) {
        const id=randomUUID();
        db.prepare(`INSERT INTO subs(id,owner,vendor,source,name,amount,currency,freq,charge,certainty,deadline,limitCert,latest,status)
          VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(id,owner,p.vendor,source,p.name,p.amount,p.currency,p.freq,p.charge,
          p.charge===null?'desconocida':'confirmada',p.deadline,p.deadline===null?'desconocida':'confirmada',m.received,p.recurring?'activa':'observación');
        s=db.prepare('SELECT * FROM subs WHERE id=?').get(id);
      } else if (m.received >= s.latest && s.status!=='cancelada' &&
          (!s.edited || (p.charge!==null && s.charge!==null && p.charge>s.charge && m.received>=s.charge))) {
        const gap=(m.received-s.latest)/DAY;
        const same=p.amount!==null && p.amount===s.amount && p.currency===s.currency;
        const cadence=same && ((gap>=27 && gap<=32)?'mensual':(gap>=6 && gap<=8)?'semanal':(gap>=364 && gap<=366)?'anual':null);
        const estimate=cadence ? m.received+(m.received-s.latest) : null;
        const charge=p.charge??estimate??s.charge;
        const newCycle=charge!==null && s.charge!==null && charge>s.charge && m.received>=s.charge;
        const dl=p.deadline??(newCycle?null:s.deadline);
        const status=s.status==='observación' && (p.recurring || cadence)?'activa':s.status;
        const datesChanged=dl!==s.deadline || charge!==s.charge;
        let resumeAlerts=newCycle;
        if (datesChanged) {
          const revoked=db.prepare("UPDATE orders SET state='revocada' WHERE sub=? AND state='autorizada'").run(s.id);
          resumeAlerts ||= revoked.changes>0;
          db.prepare("UPDATE alerts SET state='suprimido' WHERE sub=? AND cycle=? AND state='en cola'").run(s.id,s.cycle);
        }
        db.prepare(`UPDATE subs SET amount=coalesce(?,amount),currency=coalesce(?,currency),freq=coalesce(?,freq),
          charge=?,certainty=?,deadline=?,limitCert=?,latest=?,status=?,cycle=cycle+?,
          edited=CASE WHEN ? THEN 0 ELSE edited END,confidence=?,
          decision=CASE WHEN ? THEN NULL ELSE decision END,snooze=CASE WHEN ? THEN NULL ELSE snooze END WHERE id=?`)
          .run(p.amount,p.currency,p.freq||cadence||null,charge,p.charge!==null?'confirmada':estimate!==null?'estimada':s.certainty,
          dl,dl===null?'desconocida':'confirmada',m.received,status,+newCycle,+newCycle,p.recurring?'explícita':cadence?'inferida por repetición':s.confidence,+resumeAlerts,+datesChanged,s.id);
      }
      db.prepare('INSERT INTO receipts VALUES(?,?,?,?,?)').run(owner,source,p.fingerprint,s.id,m.received);
      added++;
    }
    return {added,duplicates};
  });
}
export function validAmount(value) {
  if (value==null || value==='') return null;
  const str=String(value);
  if (!/^\d{1,12}(\.\d{1,2})?$/.test(str)) fail('Importe inválido. Usa dígitos y punto decimal.');
  return str;
}
