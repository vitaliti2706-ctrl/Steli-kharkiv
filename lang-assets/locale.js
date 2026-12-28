(()=>{'use strict';
const config=window.PotolokLocaleData||{},dictionary=config.dictionary||{}, localeNames={uk:'Українська',ru:'Русский',en:'English'},clean=s=>String(s||'').replace(/\s+/g,' ').trim(),originals=new WeakMap(),aOriginal=new WeakMap();
const supported=new Set(['/','/index.html','/gallery.html','/service.html','/karnizy.html','/ai-visualization.html','/lighting.html','/reviews.html','/vidy-natyazhnyh-steley.html','/about.html']);
function pathLanguage(path){const m=/^\/(ru|en)(?:\/|$)/.exec(path);return m?m[1]:'uk'}
function basePath(path){let p=String(path||'').replace(/^\/(?:ru|en)(?=\/|$)/,'');if(!p||p==='/index.html')p='/';return p}
function localizedPath(path,locale){const base=basePath(path);return supported.has(base)?(locale==='uk'?'':'/'+locale)+base:path}
let lang=pathLanguage(location.pathname);
const validLocale=x=>Object.prototype.hasOwnProperty.call(localeNames,x);
function route(input,locale=lang){
 if(typeof input!=='string'||!input||input.startsWith('#'))return input;
 try{const u=new URL(input,location.href);if(u.origin!==location.origin&&!['www.potolok.in.ua','potolok.in.ua'].includes(u.hostname))return input;if(!supported.has(basePath(u.pathname)))return input;if(u.searchParams.has('source')){const now=new URLSearchParams(location.search);for(const k of ['gclid','gbraid','wbraid','utm_source','utm_medium','utm_campaign','utm_content','utm_term','gad_source','gad_campaignid'])if(now.has(k)&&!u.searchParams.has(k))u.searchParams.set(k,now.get(k))}return localizedPath(u.pathname,locale)+u.search+u.hash}catch{return input}
}
function rewriteLink(a){if(!a||a.closest('.pm-language')||!a.hasAttribute('href'))return;const before=a.getAttribute('href'),after=route(before);if(after!==before)a.setAttribute('href',after)}
function updateMeta(){const m=config.meta?.[lang];if(!m)return;document.title=m.title;document.querySelector('meta[name="description"]')?.setAttribute('content',m.description);document.querySelector('meta[property="og:title"]')?.setAttribute('content',m.title);document.querySelector('meta[property="og:description"]')?.setAttribute('content',m.description);document.querySelector('meta[property="og:url"]')?.setAttribute('content',m.url);document.querySelector('meta[property="og:locale"]')?.setAttribute('content',{uk:'uk_UA',ru:'ru_UA',en:'en_GB'}[lang]);document.querySelector('link[rel="canonical"]')?.setAttribute('href',m.url);if(m.imageAlt)document.querySelector('meta[property="og:image:alt"]')?.setAttribute('content',m.imageAlt);const schemas=config.schemas?.[lang];if(schemas){document.querySelectorAll('script[type="application/ld+json"]').forEach((node,i)=>{if(schemas[i])node.textContent=JSON.stringify(schemas[i])})}}
function updateBar(){const bar=document.querySelector('.pm-language');if(!bar)return;bar.setAttribute('aria-label',{uk:'Мова сайту',ru:'Язык сайта',en:'Website language'}[lang]);bar.querySelector('.pm-language__note').textContent={uk:'Мова сайту',ru:'Язык сайта',en:'Website language'}[lang];for(const a of bar.querySelectorAll('a[data-locale]')){const l=a.dataset.locale;a.setAttribute('aria-current',l===lang?'page':'false');const p=localizedPath(location.pathname,l);a.setAttribute('href',p+location.search+location.hash)}}
function choose(l,push=true){if(!validLocale(l))return;if(push){const p=localizedPath(location.pathname,l);if(p!==location.pathname){try{history.pushState(history.state,'',p+location.search+location.hash)}catch{location.assign(p+location.search+location.hash);return}}}lang=l;render()}
document.addEventListener('click',e=>{const a=e.target.closest?.('a[href]');if(!a)return;if(a.matches('.pm-language a[data-locale]')){if(e.button===0&&!e.metaKey&&!e.ctrlKey&&!e.shiftKey&&!e.altKey){e.preventDefault();choose(a.dataset.locale)}return}rewriteLink(a)},true);
window.addEventListener('popstate',()=>choose(pathLanguage(location.pathname),false));
window.addEventListener('hashchange',updateBar);window.addEventListener('pageshow',()=>{const next=pathLanguage(location.pathname);if(next!==lang)choose(next,false);else updateBar()});
const ignored='script,style,noscript,svg,canvas,textarea,input,[contenteditable="true"],.pm-language,[data-no-translate]';
const compoundRoots='#promoLink,#promoDots,#rv2PhotoTrack,#rv2PhotoDots,#rv2ReviewDots,#rv2Note,#rv2Pause,#rv1Status,#rv1More,#reviewsGrid,#rv2ReviewTrack,#reviewCount,#rv1Dialog,#calc,#potolok-visualization,#pv-place-dialog,#pv-draw-dialog,#pv-compare-dialog,#pv-cart-tray,#contacts,#leadConfirmation,#leadPhotos,#leadStatus,#kb-lead-dialog,#sc-dialog,#cards,#tabs,#results,#selection,#bottom,#classic,.lighting-try-session-status';
function blockedContent(el,attr=false){
 if(!el||el.closest(attr?ignored.replace('textarea,input,','').replace('svg,canvas,',''):ignored))return true;
 const card=el.closest('article.review');
 if(card && !el.closest('[data-review-ui],.review-meta,.stars')) {
  // Reviewer-provided content and personal names are never machine-translated.
  if(el.closest('p,b,small'))return true;
 }
 return false;
}
const shortSet=new Set(['Показати','Акція','Оцінка','з 5','Роботи:','Площа:','Периметр:','Мінімальне замовлення:','м.п.','грн','шт.','од.','поз.','арт.','Розміщено','Розміщено:','Обрано','Обрано:','Розмір','Ширина','градусів','залишилось','понад вибір','Параметри','Позицій:','кількість:','Знайдено:','Кількість','Фото','Харків','Додано','із 5','Вилучити','Сума:','м²','см','сума']);
const phrases=[...new Set([...(config.compound||[]),...Object.keys(dictionary).filter(k=>k.length>=8&&k.length<=120&&/[А-Яа-яІіЇїЄє]/.test(k))])].filter(k=>dictionary[k]&&(k.length>=5||shortSet.has(k))).sort((a,b)=>b.length-a.length);
const escapeRE=s=>s.replace(/[.*+?^$${}()|[\]\\]/g,'\\$&');
const rx=phrases.length?new RegExp('(?<![\\p{L}\\p{N}])(?:'+phrases.map(escapeRE).join('|')+')(?![\\p{L}\\p{N}])','gu'):null;
function translation(src,compound=false){
 if(lang==='uk')return src;
 const i=lang==='ru'?0:1, k=clean(src),v=dictionary[k];
 if(v){const lead=src.match(/^\s*/)[0],tail=src.match(/\s*$/)[0];return lead+v[i]+tail}
 if(!compound||!rx)return src;
 const translated=src.replace(rx,m=>dictionary[m]?.[i]||m);return lang==='en'?translated.replace(/\b1 items\b/g,'1 item').replace(/\b1 units\b/g,'1 unit').replace(/\b1 pcs\b/g,'1 pc'):translated;
}

function staticSource(el,current,attr=null){try{const map=JSON.parse(el.getAttribute('data-pm-static')||'{}');if(attr){const m=map.attrs?.[attr];return m&&clean(current)===clean(m[1])?m[0]:current}for(const [ua,translated] of map.text||[]){if(clean(current)===clean(translated))return ua}}catch{}return current}
function textNode(n){
 const parent=n.parentElement;
 if(blockedContent(parent))return;
 const current=n.nodeValue;
 let memo=originals.get(n);
 if(!memo||current!==memo.output)memo={source:staticSource(parent,current),output:current};
 let next=translation(memo.source,!!parent.closest(compoundRoots));
 if(parent.id==='totalPrice'&&lang!=='uk'&&parent.dataset.amount!==undefined&&parent.dataset.amount!==''&&Number.isFinite(Number(parent.dataset.amount))){const n=Number(parent.dataset.amount);next=new Intl.NumberFormat(lang==='en'?'en-GB':'ru-UA',{style:'currency',currency:'UAH',currencyDisplay:lang==='en'?'code':'symbol',maximumFractionDigits:2,minimumFractionDigits:0}).format(n)}
 if(parent.id==='calcDetails'&&lang!=='uk'){const m=/^Площа: ([0-9.]+) м² • Периметр: ([0-9.]+) м.п. • Мінімальне замовлення: ([0-9]+) грн$/.exec(clean(memo.source));if(m){const fmt=n=>new Intl.NumberFormat(lang==='en'?'en-GB':'ru-UA',{maximumFractionDigits:4}).format(Number(n));next=lang==='en'?('Area: '+fmt(m[1])+' m² • Perimeter: '+fmt(m[2])+' m • Minimum order: UAH '+fmt(m[3])):('Площадь: '+fmt(m[1])+' м² • Периметр: '+fmt(m[2])+' пог. м • Минимальный заказ: '+fmt(m[3])+' грн')}}
 if(parent.matches('[data-cart-status]')&&lang!=='uk'){const m=/^Розміщено (\d+) з (\d+) · залишилось (\d+)(?: · понад вибір (\d+))?$/.exec(clean(memo.source));if(m){next=lang==='en'?'Placed '+m[1]+' of '+m[2]+' · remaining '+m[3]+(m[4]?' · above selection '+m[4]:''):'Размещено '+m[1]+' из '+m[2]+' · осталось '+m[3]+(m[4]?' · сверх выбора '+m[4]:'')}}
 if(parent.matches('time.review-date')&&lang!=='uk'){const m=/^(\d{2})\.(\d{2})\.(\d{4})$/.exec(clean(memo.source));if(m){const date=new Date(Date.UTC(+m[3],+m[2]-1,+m[1]));next=new Intl.DateTimeFormat(lang==='en'?'en-GB':'ru-UA',{day:'2-digit',month:lang==='en'?'short':'2-digit',year:'numeric',timeZone:'UTC'}).format(date)}}
 if(next===current&&memo.source===current&&!dictionary[clean(memo.source)])return;
 const option=parent.closest('option');if(option&&!option.hasAttribute('value'))option.setAttribute('value',option.value);
 if(next!==current)n.nodeValue=next;
 memo.output=next;originals.set(n,memo);
}
function attrs(el){
 if(blockedContent(el,true))return;
 let memo=aOriginal.get(el)||{};
 for(const attr of ['title','alt','aria-label','aria-valuetext','placeholder']){
  const current=el.getAttribute(attr);if(current===null)continue;
  let m=memo[attr];if(!m||m.output!==current)m={source:staticSource(el,current,attr),output:current};
  const next=translation(m.source,!!el.closest(compoundRoots));
  if(next!==current)el.setAttribute(attr,next);
  m.output=next;memo[attr]=m;
 }
 aOriginal.set(el,memo);
}
const svgOriginal=new WeakMap(), svgMap=config.svgs||{}, svgReverse=new Map();
Object.entries(svgMap).forEach(([a,vs])=>vs.forEach(v=>svgReverse.set(v,a)));
function localizeImage(img){
 let current=img.getAttribute('src');try{if(current&&!current.startsWith('data:')){const u=new URL(current,location.href);if(u.origin===location.origin)current=u.pathname}}catch{}
 const source=svgMap[current]?current:svgReverse.get(current)||svgOriginal.get(img);
 if(!source||!svgMap[source]||(!svgMap[current]&&!svgReverse.has(current)&&current!==svgOriginal.get(img)))return;
 const next=lang==='uk'?source:svgMap[source][lang==='ru'?0:1];svgOriginal.set(img,source);if(current!==next)img.setAttribute('src',next);
}
function scan(el){
 if(!el||el.nodeType!==1||el.closest(ignored.replace('textarea,input,','')))return;
 const w=document.createTreeWalker(el,NodeFilter.SHOW_TEXT);while(w.nextNode())textNode(w.currentNode);
 if(el.matches('[title],[alt],[aria-label],[aria-valuetext],[placeholder]'))attrs(el);
 el.querySelectorAll('[title],[alt],[aria-label],[aria-valuetext],[placeholder]').forEach(attrs);if(el.matches('a[href]'))rewriteLink(el);el.querySelectorAll('a[href]').forEach(rewriteLink);
 if(Object.keys(svgMap).length){if(el.matches('img'))localizeImage(el);el.querySelectorAll('img').forEach(localizeImage)}
}
// Store only auto-generated lines inside this document, not user free text or contact details.
const generatedFields=new Map();
for(const [field,raw] of window.POTOLOK_LOCALE_PENDING_GENERATED||[]){let m=generatedFields.get(field)||new Map();m.set(raw,raw);generatedFields.set(field,m)}
function generatedLine(field,raw){let m=generatedFields.get(field)||new Map();const shown=translation(raw,true);m.set(raw,shown);generatedFields.set(field,m);return shown}
function canonicalLine(field,line){const m=generatedFields.get(field);if(m)for(const [raw,shown] of m)if(line===shown)return raw;return line}
function localizeGenerated(){for(const [field,m] of generatedFields){if(!field.isConnected){generatedFields.delete(field);continue}const lines=field.value.split('\n');let changed=false;for(const [raw,old] of m){const next=translation(raw,true),i=lines.indexOf(old);if(i>=0&&next!==old){lines[i]=next;m.set(raw,next);changed=true}}if(changed){field.value=lines.join('\n');field.dispatchEvent(new Event('input',{bubbles:true}))}}}

function render(){document.documentElement.lang=lang; if(document.body){scan(document.body);localizeGenerated();updateBar()} updateMeta();document.dispatchEvent(new CustomEvent('potolok-language-change',{detail:{lang}}))}
window.PotolokLocale={get language(){return lang},route,basePath,pathLanguage,translate:s=>translation(String(s),true),translateTree:scan,generatedLine,canonicalLine,refresh:render,setLanguage:l=>choose(l)};
let dynamicQueued=false;const dirty=new Set();
const observer=new MutationObserver(records=>{
 for(const r of records){const el=r.target.nodeType===1?r.target:r.target.parentElement;if(el&&!el.closest(ignored.replace('textarea,input,','')))dirty.add(el)}
 if(!dirty.size||dynamicQueued)return;dynamicQueued=true;requestAnimationFrame(()=>{
  dynamicQueued=false;observer.disconnect();const nodes=[...dirty];dirty.clear();for(const el of nodes)if(el.isConnected)scan(el);observe();
 });
});
function observe(){if(document.body)observer.observe(document.body,{subtree:true,childList:true,characterData:true,attributes:true,attributeFilter:['title','alt','aria-label','aria-valuetext','placeholder','src','href']})}
function init(){for(const [field,raw] of window.POTOLOK_LOCALE_PENDING_GENERATED||[]){let m=generatedFields.get(field)||new Map();m.set(raw,raw);generatedFields.set(field,m)}render();observe();const bar=document.querySelector('.pm-language');if(bar){function offset(){if(bar.offsetHeight)document.documentElement.style.setProperty('--pm-bar-height',bar.offsetHeight+'px')}offset();window.addEventListener('resize',offset);if(typeof ResizeObserver!=='undefined')new ResizeObserver(offset).observe(bar)}}
if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',init,{once:true});else init();
})();
