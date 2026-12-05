const $=q=>document.querySelector(q);
const main=$('#main'),dialog=$('#dialog');
let state, busy=false, onSubmit, toastTimer;
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const byId=id=>state.subs.find(s=>s.id===id);
const money=(s)=>s.amount===null?'Importe desconocido':`${Number(s.amount).toLocaleString('es-CL',{maximumFractionDigits:2})} ${esc(s.currency||'(moneda desconocida)')}`;
const date=n=>n==null?'Sin fecha':new Intl.DateTimeFormat('es-CL',{timeZone:state.prefs.zone,day:'2-digit',month:'short',year:'numeric',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).format(n);
const opt=(values,value)=>values.map(v=>`<option ${v===value?'selected':''} value="${esc(v)}">${esc(v||'Desconocida')}</option>`).join('');
const btn=(key,label,id='',cls='')=>`<button type="button" class="${cls}" data-act="${key}" data-id="${esc(id)}">${esc(label)}</button>`;
const badge=(label,warn=false)=>`<span class="badge ${warn?'warn':''}">${esc(label)}</span>`;
function toast(text){$('#toast').textContent=text;clearTimeout(toastTimer);toastTimer=setTimeout(()=>$('#toast').textContent='',7000);}
async function api(path,data){
  const res=await fetch('/api/'+path,data===undefined?{}:{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});
  const result=await res.json();
  if(!res.ok)throw Object.assign(Error(result.error),{earlier:result.earlier,status:res.status});
  return result;
}
async function change(path,data,message){
  state=await api(path,data);render();
  if(message)toast(message);return state.result;
}
function modal(title,fields,action,label){
  $('#dtitle').textContent=title;$('#fields').innerHTML=fields;$('#submit').textContent=label;$('#form-error').textContent='';
  onSubmit=action;if(!dialog.open)dialog.showModal();
}
$('#back').onclick=$('#close').onclick=()=>dialog.close();
$('#form').onsubmit=async e=>{
  e.preventDefault();if(busy)return;busy=true;$('#submit').disabled=true;
  try{await onSubmit(Object.fromEntries(new FormData(e.target)));dialog.close();}
  catch(err){$('#form-error').textContent=err.message;}
  finally{busy=false;$('#submit').disabled=false;}
};
function demoBox(){return `<section class="demo" aria-label="Controles de demostración"><div><h2>Buzón de prueba</h2>
<p>Dos copias del mismo recibo de Luma Studio.</p>${btn('import','Importar 2 copias','','lime')}</div>
<div class="clock"><small>Reloj de prueba · ${esc(state.prefs.zone)}</small><time>${date(state.clock)}</time><div class="buttons">${[1,2,24].map(h=>btn('advance','+ '+h+' h',h,'ghost')).join('')}</div></div></section>`;}
function service(s){
  const order=state.orders.find(o=>o.sub===s.id && o.cycle===s.cycle && o.state!=='revocada');
  const overdue=s.deadline!==null && s.deadline<=state.clock;
  let note='';
  if(s.status!=='cancelada'){
    if(s.deadline===null)note='Plazo desconocido. No podemos garantizar que aún estés a tiempo.';
    else if(overdue)note='El plazo indicado para este ciclo ya venció.';
    else if(s.limitCert==='estimada')note='El plazo es estimado. Verifícalo con el proveedor.';
  }
  const label=s.status==='cancelada'?'Cancelada':order?'Orden '+order.state:s.decision==='mantener'?'Mantener este ciclo':s.snooze?'Pospuesta':'Activa';
  const manual=s.source!=='Demo' || ['fallida','pendiente'].includes(order?.state);
  return `<article class="sub"><div class="split"><div class="service"><span class="avatar" aria-hidden="true">${esc(s.name.slice(0,1).toUpperCase())}</span>
<div><h3>${esc(s.name)}</h3><small>${esc(s.source)} · detección ${esc(s.confidence)} · ciclo ${s.cycle}${s.edited?' · corregido en el panel':''}${s.unknown?' · no reconocida':''}</small></div></div>
<div><div class="amount">${money(s)}</div><small>${esc(s.freq||'Frecuencia desconocida')}</small></div></div>
<div class="facts"><div><small>Próximo cobro · ${esc(s.certainty)}</small><b>${date(s.charge)}</b></div>
<div><small>Plazo para cancelar · ${esc(s.limitCert)}</small><b>${date(s.deadline)}</b></div><div><small>Estado</small>${badge(label,overdue || ['fallida','pendiente'].includes(order?.state))}</div></div>
${note?`<p class="note">${esc(note)}</p>`:''}${s.snooze?`<p>Recordatorio para el ${date(s.snooze)}.</p>`:''}
${order?`<p class="manual proof">Orden ${esc(order.state)} · ${date(order.at)}${order.proof?' · Comprobante '+esc(order.proof):''}</p>`:''}
${manual?'<p class="manual">Gestión manual: abre la app o el sitio oficial del proveedor, entra a Cuenta → Suscripción, revisa la renovación y conserva el comprobante de baja.</p>':''}
<div class="actions buttons">${s.status==='activa' && !order ? btn('keep','Mantener',s.id)+btn('cancel','Cancelar',s.id,'primary')+btn('snooze','Recordarme en 2 horas',s.id):''}
${order?.state==='autorizada'?btn('revoke','Revocar orden',s.id):''}${btn('edit','Corregir datos',s.id,'link')}</div></article>`;
}
function activity(compact=false){
  const logs=[...state.alerts.map(n=>({...n,type:'aviso',detail:n.channel+' · '+n.state})),...state.orders.map(o=>({...o,type:'orden',at:o.attempted??o.at,label:'Orden '+o.state,detail:o.proof||('Ejecución programada · '+date(o.at))}))].sort((a,b)=>b.at-a.at);
  const list=compact?logs.slice(0,3):logs;
  return `<section class="panel">${list.length?list.map(n=>`<div class="log"><time>${date(n.at)}</time><div><strong>${esc(n.label)}</strong><small class="proof">${esc(n.name)} · ${esc(n.detail)}</small></div>${badge(n.type)}</div>`).join(''):'<p class="muted">Aquí aparecerán los avisos por canal y las órdenes con su resultado.</p>'}</section>`;
}
function overview(){
  const active=state.subs.filter(s=>s.status==='activa'),next=active.filter(s=>s.charge!==null && s.charge>=state.clock && s.charge<state.clock+7*86400000);
  return `<div class="hero"><div><h1>Panel de control</h1><p class="subtitle">Tus renovaciones y el tiempo que tienes para decidir.</p></div></div>
${state.demo?demoBox():''}<div class="metrics">${[['Suscripciones activas',active.length],['Cobros en 7 días',next.length],['Avisos registrados',state.alerts.length]].map(([k,v])=>`<div class="metric"><span>${k}</span><strong>${v}</strong></div>`).join('')}</div>
<div class="sectionhead"><h2>Suscripciones</h2><small>${state.receipts} recibo(s) único(s)</small></div>
${state.subs.length?state.subs.map(service).join(''):`<div class="panel empty"><h3>Aún no hay suscripciones</h3><p>${state.demo?'Importa las dos copias de prueba para ver el primer cobro.':'Conecta Gmail desde Ajustes para escanear el correo.'}</p></div>`}
<div class="sectionhead"><h2>Actividad reciente</h2><a href="#activity">Ver actividad</a></div>${activity(true)}`;
}
function settings(){const p=state.prefs;
  return `<div class="hero"><div><h1>Ajustes</h1><p class="subtitle">Elige cómo y cuándo recibir tus avisos.</p></div></div><div class="settings">
<form class="panel" id="prefs-form"><h2>Preferencias de avisos</h2><label>Intensidad<select name="intensity">${opt(['insistente','selectiva','simple'],p.intensity)}</select></label>
<small>La selectiva insiste si marcas un servicio como no reconocido o si alcanza el umbral en su moneda.</small>
<div class="formgrid"><label>Umbral de gasto<input name="threshold" type="number" min="0.01" step="0.01" required value="${p.threshold}"></label>
<label>Moneda del umbral<input name="currency" maxlength="3" required value="${esc(p.currency)}"></label></div>
<div class="row"><label class="check"><input type="checkbox" name="email" ${p.email?'checked':''}>Correo</label><label class="check"><input type="checkbox" name="mobile" ${p.mobile?'checked':''}>Móvil</label></div>
<label>Zona horaria<input name="zone" required value="${esc(p.zone)}"></label><div class="formgrid"><label>Desde (0–23 h)<input name="start" type="number" min="0" max="23" value="${p.start}"></label>
<label>Hasta (1–24 h)<input name="end" type="number" min="1" max="24" value="${p.end}"></label></div><p class="muted small">Los avisos urgentes de plazo, los resultados de órdenes y los recordatorios solicitados pueden llegar fuera de esta franja.</p>
<button class="primary">Guardar preferencias</button></form><section class="panel"><h2>Correo y privacidad</h2>
<p>Fuente: ${state.demo?'buzón ficticio':'Gmail'} · ${esc(state.source)}. Entrega: ${esc(state.delivery)}.</p>
<p>Último escaneo: ${date(state.lastScan)}.</p><div class="buttons">${!state.demo && state.gmailReady?btn('oauth','Conectar Gmail'):''}${!state.demo && !state.gmailReady?'<p>Configura las variables de OAuth para conectar Gmail.</p>':''}
${btn('scan','Escanear ahora')}${btn('disconnect','Desconectar')}${btn('purge','Borrar datos importados','','danger')}${state.demo?btn('reset','Reiniciar demo','','link'):''}</div></section></div>`;
}
function render(){
  const page=location.hash.slice(1)||'panel';
  $('#mode').textContent=state.demo?'Demo local':'Cuenta local';
  document.querySelectorAll('nav a').forEach(a=>{if(a.hash==='#'+page)a.setAttribute('aria-current','page');else a.removeAttribute('aria-current');});
  main.innerHTML=page==='prefs'?settings():page==='activity'?`<div class="hero"><div><h1>Actividad</h1><p class="subtitle">Avisos y órdenes de esta cuenta · ${esc(state.prefs.zone)}</p></div></div>${activity()}`:overview();
}
function editForm(s){
  const label=(name,title,value='')=>`<label>${title}<input name="${name}" value="${esc(value)}"></label>`;
  const select=(name,title,values,current)=>`<label>${title}<select name="${name}">${opt(values,current)}</select></label>`;
  const dateInput=(k,c,title)=>label(k,title,s[k]===null?'':new Date(s[k]).toISOString())+select(c,'Certeza del dato',['confirmada','estimada','desconocida'],s[c]);
  const fields=label('name','Servicio',s.name)+'<div class="formgrid">'+label('amount','Importe',s.amount)+label('currency','Moneda (ISO)',s.currency)+'</div>'+
    select('freq','Frecuencia',['','semanal','mensual','anual'],s.freq||'')+dateInput('charge','certainty','Próximo cobro · ISO con zona')+dateInput('deadline','limitCert','Plazo de cancelación · ISO con zona')+
    `<label class="check"><input name="unknown" type="checkbox" ${s.unknown?'checked':''}>No reconozco esta suscripción</label><small>Cambiar las fechas revoca las órdenes aún programadas.</small>`;
  modal('Corregir suscripción',fields,d=>change('edit',{...d,id:s.id,cycle:s.cycle,unknown:!!d.unknown},'Datos guardados.'),'Guardar cambios');
}
main.addEventListener('click',async e=>{
  const target=e.target.closest('[data-act]');if(!target || busy)return;
  const {act:k,id}=target.dataset,s=byId(id),payload=s?{id,cycle:s.cycle}:{};
  const action=(kind,extra={})=>change('act',{...payload,kind,...extra});
  busy=true;target.disabled=true;
  try{
    if(k==='import'){const r=await change('import',{});toast(`${r.added} recibo(s) nuevo(s) · ${r.duplicates} duplicado(s) omitido(s).`);}
    if(k==='advance')await change('advance',{hours:Number(id)},'Reloj actualizado.');
    if(k==='keep'){await action('keep');toast('Avisos cerrados para este ciclo.');}
    if(k==='revoke'){await action('revoke');toast('Orden revocada.');}
    if(k==='snooze'){
      try{await action('snooze');toast('Recordatorio programado.');}
      catch(err){if(err.earlier===undefined)throw err;
        modal('Posponer cruza el plazo',`<p>${esc(err.message)} Próximo recordatorio: ${date(err.earlier)}.</p>`,()=>action('snooze',{earlier:true}),'Recordarme antes');}
    }
    if(k==='edit')editForm(s);
    if(k==='cancel'){
      if(s.source!=='Demo'){modal('Cancelar manualmente','<p>Abre la app oficial del servicio y entra a Cuenta → Suscripción → Gestionar o cancelar. Comprueba la fecha efectiva y guarda la confirmación.</p>',async()=>{},'Entendido');}
      else modal('Autorizar cancelación',`<p>Suscripción: <strong>${esc(s.name)}</strong> · ciclo ${s.cycle}. Plazo: ${date(s.deadline)}.</p>
<label>Ejecutar<select name="when">${opt(['en una hora','ahora'],'en una hora')}</select></label><label>Resultado del proveedor simulado<select name="outcome">${opt(['éxito','fallo','pendiente'],'éxito')}</select></label>
<label class="check"><input type="checkbox" required name="confirm">Autorizo cancelar esta suscripción en el momento elegido.</label>`,
        d=>action('authorize',{when:d.when,outcome:d.outcome,confirm:d.confirm==='on'}),'Autorizar orden simulada');
    }
    if(k==='oauth'){const r=await api('oauth',{});location.assign(r.url);}
    if(k==='scan')await change('scan',{},'Escaneo completado.');
    if(k==='disconnect'){const r=await change('disconnect',{purge:false});toast(r.notice);}
    if(k==='purge'||k==='reset')modal(k==='reset'?'Reiniciar demo':'Borrar datos importados','<p>Se eliminarán las suscripciones, los recibos, los avisos y las órdenes de esta cuenta.</p>',
      ()=>change(k==='reset'?'reset':'disconnect',{purge:true},'Datos eliminados.'),'Confirmar');
  }catch(err){toast(err.message);}finally{busy=false;target.disabled=false;}
});
main.addEventListener('submit',async e=>{
  e.preventDefault();const d=Object.fromEntries(new FormData(e.target));try{
    if(e.target.id==='login'){state=await api('login',d);render();return;}
    if(e.target.id==='prefs-form')await change('prefs',{...d,email:!!d.email,mobile:!!d.mobile,start:Number(d.start),end:Number(d.end),threshold:Number(d.threshold)},'Preferencias guardadas.');
  }catch(err){toast(err.message);}
});
window.addEventListener('hashchange',()=>{if(state)render();});
async function boot(){
  try{state=await api('state');render();}
  catch(err){if(err.status===401)main.innerHTML='<h1>Acceso al panel</h1><form id="login" class="panel login"><label>Clave local<input name="key" required type="password" autocomplete="current-password"></label><button class="primary">Ingresar</button></form>';else main.textContent=err.message;}
}
boot();
setInterval(async()=>{if(!state||state.demo||busy||dialog.open||location.hash==='#prefs'||document.hidden)return;try{state=await api('state');render();}catch{/* Conserva la vista de la última lectura. */}},20000);
