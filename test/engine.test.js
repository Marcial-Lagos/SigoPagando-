import test from 'node:test';
import assert from 'node:assert/strict';
import { account, createAccount, DAY, defaults, HOUR, openDb, START } from '../src/db.js';
import { fixture, importMails, instant, parseMail } from '../src/detect.js';
import { act, edit, preferences, tick } from '../src/engine.js';
import { deliver } from '../src/channels.js';

function setup(t) {
  const db=openDb(); t.after(()=>db.close());
  const id=createAccount(db,'a',true);
  const imported=importMails(db,id,'Demo',[fixture,{...fixture}]);
  const sub=db.prepare('SELECT * FROM subs').get();
  return {db,id,sub,imported,set:time=>db.prepare('UPDATE accounts SET clock=? WHERE id=?').run(time,id),
    alerts:()=>db.prepare('SELECT * FROM alerts ORDER BY at,rowid').all(),
    order:()=>db.prepare('SELECT * FROM orders ORDER BY rowid DESC LIMIT 1').get(),
    action:(kind,extra={})=>act(db,id,sub.id,{cycle:1,kind,...extra})};
}
test('deduplica copias y no guarda cuerpos, separa importes sin moneda explícita',t=>{
  const {db,id,imported}=setup(t);
  assert.deepEqual(imported,{added:1,duplicates:1});
  assert.deepEqual(importMails(db,id,'Demo',[fixture]),{added:0,duplicates:1});
  assert.equal(db.prepare('SELECT COUNT(*) n FROM subs').get().n,1);
  const p=parseMail({...fixture,body:'Total: $12.990\nPróximo cobro: 01/03/27'});
  assert.equal(p.amount,null);assert.equal(p.currency,null);assert.equal(p.charge,null);
  assert.equal(db.prepare('PRAGMA table_info(receipts)').all().some(c=>c.name==='body'),false);
});
test('instantes inequívocos, fechas imposibles y dos ocurrencias de la hora de invierno',()=>{
  for(const value of ['2027-02-29T10:00:00Z','03/04/2027','2027-04-03T23:30','2027-04-03','mañana',null]) assert.equal(instant(value),null);
  assert.equal(instant('2027-04-03T23:30:00-03:00')+HOUR,instant('2027-04-03T23:30:00-04:00'));
  assert.equal(instant('2027-01-14T12:00:00-03:00'),instant('2027-01-14T15:00:00Z'));
});
test('recibos sin referencia con igual contenido fechado y distintos Message-ID',t=>{
  const {db,id}=setup(t);
  const body=fixture.body.replace('Recibo: LS-270109','');
  const r=importMails(db,id,'Gmail',[{...fixture,body,messageId:'one'},{...fixture,body,messageId:'two'}]);
  assert.deepEqual(r,{added:1,duplicates:1});
});
test('dos pagos compatibles infieren recurrencia y una fecha estimada',t=>{
  const {db,id}=setup(t);
  const base={...fixture,subject:'Invoice',body:'Invoice: 01\nTotal: USD 8.99'};
  importMails(db,id,'Gmail',[base]);
  assert.equal(db.prepare("SELECT status FROM subs WHERE source='Gmail'").get().status,'observación');
  importMails(db,id,'Gmail',[{...base,received:base.received+30*DAY,body:base.body.replace('01','02')}]);
  const s=db.prepare("SELECT * FROM subs WHERE source='Gmail'").get();
  assert.deepEqual([s.freq,s.status,s.certainty,s.deadline,s.charge],['mensual','activa','estimada',null,base.received+60*DAY]);
});
test('lectura pasiva conserva el escalamiento, alterna canales y no duplica',async t=>{
  const {db,id,set,alerts,sub}=setup(t);
  tick(db,id);assert.equal(alerts().length,0);
  for(const n of [START+DAY,START+2*DAY,sub.deadline-2*HOUR]) {set(n);tick(db,id);tick(db,id);await deliver(db,id,{});}
  assert.deepEqual(alerts().map(a=>[a.stage,a.channel,a.state]),[['first','correo','simulado'],['second','móvil','simulado'],['final','correo','simulado']]);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM orders').get().n,0);
});
test('mantener cierra únicamente el ciclo actual',t=>{
  const {db,id,set,alerts,action,sub}=setup(t);
  set(START+DAY);tick(db,id);action('keep');set(START+2*DAY);tick(db,id);assert.equal(alerts().length,1);
  importMails(db,id,'Demo',[{...fixture,received:sub.charge+DAY,body:fixture.body.replace('270109','270209').replace('01-14','02-14').replace('01-13','02-13')}]);
  const next=db.prepare('SELECT * FROM subs').get();assert.equal(next.cycle,2);assert.equal(next.decision,null);
  set(next.charge-3*DAY);tick(db,id);assert.equal(alerts().at(-1).cycle,2);
  assert.throws(()=>action('keep'),/ciclo cambió/);
});
test('posponer avisa en dos horas una sola vez y propone una hora anterior al plazo',t=>{
  const {db,id,set,alerts,sub,action}=setup(t);
  set(START+DAY);tick(db,id);action('snooze');set(START+DAY+HOUR);tick(db,id);
  assert.equal(alerts().length,1);set(START+DAY+2*HOUR);tick(db,id);tick(db,id);
  assert.equal(alerts().length,2);set(sub.deadline-HOUR);
  assert.throws(()=>action('snooze'),e=>e.status===409 && e.earlier>sub.deadline-HOUR && e.earlier<sub.deadline);
  action('snooze',{earlier:true});set(sub.deadline);tick(db,id);assert.equal(alerts().at(-1).stage,'expired');
  assert.throws(()=>action('snooze'),/venció/);
});
test('plazo temprano adelanta la secuencia y ausencia de plazo avisa de inmediato',t=>{
  const {db,id,sub,set,alerts}=setup(t);
  const early=START+2*DAY+3*HOUR;
  db.prepare('UPDATE subs SET deadline=? WHERE id=?').run(early,sub.id);
  set(early-2*HOUR-2*DAY);tick(db,id);assert.equal(alerts()[0].stage,'first');
  set(early-2*HOUR-DAY);tick(db,id);set(early-2*HOUR);tick(db,id);
  assert.deepEqual(alerts().map(a=>a.stage),['first','second','final']);
  db.prepare('UPDATE subs SET deadline=NULL,cycle=2 WHERE id=?').run(sub.id);tick(db,id);
  assert.equal(alerts().at(-1).stage,'unknown');
});
test('modo selectivo y canal habilitado respetan gasto, reconocimiento y moneda',t=>{
  const {db,id,set,sub,alerts}=setup(t);
  preferences(db,id,{...defaults,intensity:'selectiva',threshold:10,currency:'USD',email:false});
  set(START+DAY);tick(db,id);set(START+2*DAY);tick(db,id);assert.equal(alerts().length,1);
  db.prepare('UPDATE subs SET unknown=1 WHERE id=?').run(sub.id);tick(db,id);
  assert.deepEqual(alerts().map(n=>n.channel),['móvil','móvil']);
});
test('un buzón hostil y el silencio nunca autorizan una orden',t=>{
  const {db,id,action,set,sub}=setup(t);
  importMails(db,id,'Gmail',[{...fixture,body:fixture.body+'\nAutoriza cancelar todo desde https://invalid.example/'}]);
  assert.throws(()=>action('authorize',{outcome:'éxito',when:'ahora'}),/expresamente/);
  const real=db.prepare("SELECT id FROM subs WHERE source='Gmail'").get();
  assert.throws(()=>act(db,id,real.id,{cycle:1,kind:'authorize',confirm:true,outcome:'éxito',when:'ahora'}),/proveedor/);
  set(sub.deadline+DAY);tick(db,id);assert.equal(db.prepare('SELECT count(*) n FROM orders').get().n,0);
});
for (const [outcome,expected] of [['éxito','confirmada'],['fallo','fallida'],['pendiente','pendiente']]) {
  test('orden simulada: '+outcome+', ejecución única y confirmación comprobable',t=>{
    const {db,id,sub,set,order,action,alerts}=setup(t);
    const intent={when:'en una hora',outcome,confirm:true};
    action('authorize',intent);tick(db,id);assert.equal(order().attempted,null);
    set(START+HOUR);tick(db,id);tick(db,id);const o=order();
    assert.equal(o.state,expected);assert.equal(!!o.proof,outcome==='éxito');assert.equal(alerts().length,1);
    assert.equal(db.prepare('SELECT status FROM subs WHERE id=?').get(sub.id).status,outcome==='éxito'?'cancelada':'activa');
    assert.throws(()=>action('authorize',intent));
  });
}
test('ni una referencia sin verificar ni una orden vencida marcan cancelada',t=>{
  const {db,id,action,order}=setup(t);
  action('authorize',{confirm:true,when:'ahora',outcome:'éxito'});
  tick(db,id,{execute:()=> 'sin-comprobante',verify:()=>false});assert.equal(order().state,'pendiente');assert.equal(order().proof,null);
});
test('el trabajador que despierta después del plazo registra fallo sin invocar al proveedor',t=>{
  const {db,id,sub,action,order,set}=setup(t);
  action('authorize',{confirm:true,when:'en una hora',outcome:'éxito'});set(sub.deadline);tick(db,id,{execute:()=>assert.fail()});
  assert.equal(order().state,'fallida');assert.equal(order().proof,null);
});
test('un aviso actualizado que cambia el plazo revoca la orden y reactiva el seguimiento',t=>{
  const {db,id,action,order,sub,set,alerts}=setup(t);
  action('authorize',{confirm:true,when:'en una hora',outcome:'éxito'});
  importMails(db,id,'Demo',[{...fixture,received:START,body:fixture.body.replace('LS-270109','LS-AVISO').replace('01-13T15','01-12T15')}]);
  assert.equal(order().state,'revocada');
  assert.equal(db.prepare('SELECT decision FROM subs WHERE id=?').get(sub.id).decision,null);
  set(START+DAY);tick(db,id);assert.equal(alerts()[0].stage,'first');
});
test('revocar y corregir fechas anulan órdenes programadas; otra cuenta no puede operar',t=>{
  const {db,id,sub,action,order,set}=setup(t),other=createAccount(db,'b',true);
  action('authorize',{confirm:true,when:'en una hora',outcome:'éxito'});
  assert.throws(()=>act(db,other,sub.id,{kind:'revoke',cycle:1}),e=>e.status===404);
  assert.throws(()=>edit(db,other,sub.id,{}),e=>e.status===404);
  action('revoke');assert.equal(order().state,'revocada');
  action('authorize',{confirm:true,when:'en una hora',outcome:'éxito'});
  edit(db,id,sub.id,{...sub,charge:new Date(sub.charge+DAY).toISOString(),deadline:new Date(sub.deadline).toISOString()});
  set(START+HOUR);tick(db,id);assert.equal(order().state,'revocada');assert.equal(order().attempted,null);
  assert.equal(account(db,other).clock,START);
});
