(function(){
var app=document.getElementById('app'),q=document.getElementById('q'),ttl=document.getElementById('ttl');
var entries=[],done={};
try{entries=JSON.parse(localStorage.getItem('est.cache')||'[]');done=JSON.parse(localStorage.getItem('est.done')||'{}')}catch(e){}
var st='',loaded=false;
function esc(s){return String(s).replace(/[&<>"]/g,function(c){return{'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]})}
function norm(s){return String(s||'').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g,'')}
function inline(s){return esc(s).replace(/\*\*(.+?)\*\*/g,'<b>$1</b>').replace(/`(.+?)`/g,'<code>$1</code>')}
function md(t){var out=[],ul=false;String(t).split('\n').forEach(function(l){
 if(/^\s*[-•]\s+/.test(l)){if(!ul){out.push('<ul>');ul=true}out.push('<li>'+inline(l.replace(/^\s*[-•]\s+/,''))+'</li>')}
 else{if(ul){out.push('</ul>');ul=false}if(l.trim())out.push('<p>'+inline(l)+'</p>')}});
 if(ul)out.push('</ul>');return out.join('')}
function sorted(a){return a.slice().sort(function(x,y){return (x.order||0)-(y.order||0)||String(x.created_at).localeCompare(y.created_at)})}
function topics(){var m={};entries.forEach(function(e){(m[e.topic]=m[e.topic]||[]).push(e)});
 return Object.keys(m).sort(function(a,b){var oa=Math.min.apply(0,m[a].map(function(e){return e.order||0})),ob=Math.min.apply(0,m[b].map(function(e){return e.order||0}));return oa-ob||a.localeCompare(b)}).map(function(k){return[k,m[k]]})}
function card(e,showTopic){return '<button class="item" data-id="'+e.id+'"><span class="n">'+(done[e.id]?'<span class="ok">✓ repasado</span>':'')+'</span><b>'+esc(e.title)+'</b><div class="s">'+esc(showTopic?e.topic+(e.source?' · '+e.source:''):(e.source||''))+'</div></button>'}
function render(){
 var h=location.hash.slice(1),term=norm(q.value.trim());
 if(term){ttl.textContent='Resultados';var r=sorted(entries.filter(function(e){return norm([e.title,e.topic,e.source,e.body,(e.tags||[]).join(' ')].join(' ')).indexOf(term)>=0}));
  app.innerHTML=r.length?r.map(function(e){return card(e,true)}).join(''):'<p class="empty">No hay nada con “'+esc(q.value)+'”. Dile a tu asistente que lo añada.</p>';return bind()}
 if(h.indexOf('e/')===0){var e=entries.filter(function(x){return x.id===h.slice(2)})[0];
  if(!e){if(loaded)location.hash='';else app.innerHTML='<p class="empty">Cargando…</p>';return}
  ttl.textContent='Estudio Diseños';
  app.innerHTML='<button class="back" id="bk">← '+esc(e.topic)+'</button><h2>'+esc(e.title)+'</h2>'+(e.source?'<div class="s" style="color:var(--ink2)">'+esc(e.source)+'</div>':'')+'<div>'+(e.tags||[]).map(function(t){return'<span class="tag">'+esc(t)+'</span>'}).join('')+'</div><div class="body">'+md(e.body)+'</div><button class="btn'+(done[e.id]?' on':'')+'" id="dn">'+(done[e.id]?'✓ Repasado':'Marcar como repasado')+'</button>';
  document.getElementById('bk').onclick=function(){location.hash='t/'+encodeURIComponent(e.topic)};
  document.getElementById('dn').onclick=function(){done[e.id]=!done[e.id];localStorage.setItem('est.done',JSON.stringify(done));render()};return}
 if(h.indexOf('t/')===0){var tn=decodeURIComponent(h.slice(2)),l=sorted(entries.filter(function(x){return x.topic===tn}));
  ttl.textContent=tn;app.innerHTML='<button class="back" id="bk">← Todos los temas</button>'+l.map(function(x){return card(x,false)}).join('');
  document.getElementById('bk').onclick=function(){location.hash=''};return bind()}
 ttl.textContent='Estudio Diseños';
 app.innerHTML=topics().map(function(t){var n=t[1].filter(function(e){return done[e.id]}).length;return'<button class="item" data-t="'+esc(t[0])+'"><span class="n">'+n+'/'+t[1].length+' repasadas</span><b>'+esc(t[0])+'</b></button>'}).join('')||'<p class="empty">Aún no hay apuntes.</p>';
 app.innerHTML+='<p id="st">'+esc(st)+'</p>';bind()}
function bind(){[].forEach.call(app.querySelectorAll('[data-id]'),function(b){b.onclick=function(){location.hash='e/'+b.dataset.id}});
 [].forEach.call(app.querySelectorAll('[data-t]'),function(b){b.onclick=function(){location.hash='t/'+encodeURIComponent(b.dataset.t)}})}
q.addEventListener('input',render);window.addEventListener('hashchange',function(){q.value='';render()});
render();
function load(){fetch('/api/entries',{cache:'no-store'}).then(function(r){if(r.status===401){login();return null}return r.json()}).then(function(d){if(!d)return;entries=d.entries||[];loaded=true;localStorage.setItem('est.cache',JSON.stringify(entries));st='';render()}).catch(function(){st='Sin conexión: mostrando la última copia guardada.';render()})}
function login(){q.style.display='none';ttl.textContent='Estudio Diseños';
 app.innerHTML='<p>Escribe tu clave para entrar.</p><input id="k" type="password" autocomplete="current-password" style="width:100%;font:inherit;padding:12px 14px;border:1px solid var(--line);border-radius:12px;background:var(--card);min-height:46px"><div class="empty" id="er"></div><button class="btn" id="go" style="width:100%">Entrar</button>';
 var go=function(){fetch('/api/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({secret:document.getElementById('k').value})}).then(function(r){if(r.ok){q.style.display='';load()}else document.getElementById('er').textContent=r.status===429?'Demasiados intentos. Espera 15 minutos.':'Clave incorrecta.'})};
 document.getElementById('go').onclick=go;document.getElementById('k').onkeydown=function(e){if(e.key==='Enter')go()}}
load();
if('serviceWorker' in navigator)navigator.serviceWorker.register('/sw.js');
})();
