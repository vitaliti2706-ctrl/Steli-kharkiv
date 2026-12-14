// Potolok Service v1.8 TEST10 — independent Vercel API endpoint.
// Keep api/telegram-submit.js and api/objects.js unchanged.
export const config = { api: { bodyParser: { sizeLimit: '4mb' } } };
const modes = new Map([
  ['consult', '💬 НОВА КОНСУЛЬТАЦІЯ МАЙСТРА'],
  ['topic', '💡 НОВА ПРОПОЗИЦІЯ ТЕМИ'],
  ['experience', '📖 ІСТОРІЯ ВІД ВІДВІДУВАЧА'],
]);
const origins = new Set(['https://potolok.in.ua','https://www.potolok.in.ua']);
const str = v => typeof v === 'string' ? v.trim() : '';

export default async function handler(req,res) {
  res.setHeader('Cache-Control','no-store');
  const origin = req.headers?.origin;
  if (origin && !origins.has(origin)) return res.status(403).json({ok:false,error:'Origin not allowed'});
  if (origin) { res.setHeader('Access-Control-Allow-Origin',origin); res.setHeader('Vary','Origin'); }
  res.setHeader('Access-Control-Allow-Methods','POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers','Content-Type');
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'POST') return res.status(405).json({ok:false,error:'Method not allowed'});
  try {
    let body = req.body;
    if (typeof body === 'string') { try { body=JSON.parse(body); } catch { return res.status(400).json({ok:false,error:'Invalid JSON'}); } }
    if (!body || typeof body !== 'object' || Array.isArray(body)) return res.status(400).json({ok:false,error:'Invalid body'});
    if (str(body.website)) return res.status(400).json({ok:false,error:'Invalid submission'});
    const mode=str(body.mode), name=str(body.name).slice(0,120), phone=str(body.phone), message=str(body.message);
    const digits=phone.replace(/\D/g,'');
    if (!modes.has(mode) || body.consent!==true || message.length<5 || message.length>3000) return res.status(400).json({ok:false,error:'Invalid message or consent'});
    if ((mode==='consult'||phone) && (digits.length<9 || digits.length>15 || !/^[+\d\s().-]+$/.test(phone) || phone.length>40)) return res.status(400).json({ok:false,error:'Invalid phone'});
    const photos=body.photos===undefined?[]:body.photos;
    if (!Array.isArray(photos)||photos.length>5) return res.status(400).json({ok:false,error:'Invalid photos'});
    const parsed=photos.map(p=>parsePhoto(p?.dataUrl));
    if (parsed.some(p=>!p)) return res.status(400).json({ok:false,error:'Invalid image'});
    const TOKEN=process.env.TELEGRAM_BOT_TOKEN, CHAT_ID=process.env.TELEGRAM_CHAT_ID;
    if (!TOKEN||!CHAT_ID) return res.status(503).json({ok:false,error:'Telegram not configured'});
    const now=new Date();
    const date=now.toLocaleString('uk-UA',{timeZone:'Europe/Kyiv'});
    const reference=crypto.randomUUID().slice(0,8);
    const text=[modes.get(mode),'','Звернення: '+reference,'Сайт: Potolok.in.ua · Харків','Ім’я: '+(name||'не вказано'),'Телефон: '+(phone||'не вказано'),'Повідомлення: '+message,'Фото: '+photos.length+' шт.',...(mode==='experience'?['Дозвіл на публікацію без імені та контактів: '+(body.publish===true?'так, після модерації':'ні')]:[]),'Джерело: '+(str(body.source).slice(0,120)||'Розділ обслуговування'),'Дата: '+date].join('\n');
    const endpoint=`https://api.telegram.org/bot${TOKEN}/`;
    const response=await fetch(endpoint+'sendMessage',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({chat_id:CHAT_ID,text,disable_web_page_preview:true}),signal:AbortSignal.timeout(10000)});
    const result=await response.json().catch(()=>null);
    if (!response.ok||result?.ok!==true) return res.status(502).json({ok:false,error:'Telegram rejected message'});
    let photosSent=0;
    for (let i=0;i<parsed.length;i++) {
      try {
        const photo=parsed[i], form=new FormData();
        form.append('chat_id',CHAT_ID);
        form.append('caption',`Звернення ${reference} · Фото ${i+1}/${photos.length}`);
        form.append('photo',new Blob([photo.bytes],{type:photo.mime}),`photo_${i+1}.${photo.ext}`);
        const r=await fetch(endpoint+'sendPhoto',{method:'POST',body:form,signal:AbortSignal.timeout(6000)});
        const j=await r.json().catch(()=>null);
        if(r.ok&&j?.ok===true) photosSent++;
      } catch { /* Text was delivered; report partial photo delivery. */ }
    }
    return res.status(200).json({ok:true,photosSent,photosRequested:photos.length});
  } catch { return res.status(502).json({ok:false,error:'Unable to confirm delivery'}); }
}
function parsePhoto(value) {
  if(typeof value!=='string'||value.length>700000) return null;
  const m=/^data:(image\/(jpeg|png|webp));base64,([A-Za-z0-9+/]+={0,2})$/.exec(value);
  if(!m || m[3].length%4!==0) return null;
  const bytes=Buffer.from(m[3],'base64');
  const good=m[2]==='jpeg'?bytes[0]===255&&bytes[1]===216&&bytes[2]===255:m[2]==='png'?bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])):bytes.toString('ascii',0,4)==='RIFF'&&bytes.toString('ascii',8,12)==='WEBP';
  return good?{bytes,mime:m[1],ext:m[2]==='jpeg'?'jpg':m[2]}:null;
}
