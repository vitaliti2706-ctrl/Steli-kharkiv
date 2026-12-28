import crypto from 'node:crypto';

const SUPABASE_URL = process.env.SUPABASE_URL;
const SUPABASE_SECRET_KEY = process.env.SUPABASE_SECRET_KEY;
const SERVICE_PIN = String(process.env.SERVICE_PIN || '');
const SERVICE_TOKEN_SECRET = String(process.env.SERVICE_TOKEN_SECRET || '');
const TELEGRAM_BOT_TOKEN = String(process.env.TELEGRAM_BOT_TOKEN || '');
const TELEGRAM_CHAT_ID = String(
  process.env.TELEGRAM_CHAT_ID ||
  process.env.TELEGRAM_ADMIN_CHAT_ID ||
  process.env.CHAT_ID ||
  ''
);

async function notifyTelegram(text) {
  if (!TELEGRAM_BOT_TOKEN || !TELEGRAM_CHAT_ID) {
    return false;
  }

  try {
    const response = await fetch(
      `https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          chat_id: TELEGRAM_CHAT_ID,
          text: String(text || '').slice(0, 3900),
          disable_web_page_preview: true
        })
      }
    );

    if (!response.ok) {
      console.error('Telegram notification failed:', await response.text());
      return false;
    }

    return true;
  } catch (error) {
    console.error('Telegram notification error:', error);
    return false;
  }
}

function json(res, status, body) {
  res.status(status).setHeader('Content-Type', 'application/json; charset=utf-8');
  res.end(JSON.stringify(body));
}

function headers(extra = {}) {
  return {
    apikey: SUPABASE_SECRET_KEY,
    Authorization: `Bearer ${SUPABASE_SECRET_KEY}`,
    'Content-Type': 'application/json',
    ...extra
  };
}

function makeAccessKey() {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = crypto.randomBytes(8);
  let value = '';

  for (let i = 0; i < 8; i += 1) {
    value += alphabet[bytes[i] % alphabet.length];
  }

  return `${value.slice(0, 4)}-${value.slice(4)}`;
}

function hashAccessKey(value) {
  return crypto.createHash('sha256').update(String(value)).digest('hex');
}

function normalizeCredential(value) {
  const lookalikes = {
    'А':'A','В':'B','С':'C','Е':'E','Н':'H','К':'K','М':'M',
    'О':'O','Р':'P','Т':'T','Х':'X','І':'I',
    'а':'A','в':'B','с':'C','е':'E','н':'H','к':'K','м':'M',
    'о':'O','р':'P','т':'T','х':'X','і':'I'
  };

  return String(value || '')
    .normalize('NFKC')
    .trim()
    .toUpperCase()
    .replace(/[АВСЕНКМОРТХІавсенкмортхі]/g, ch => lookalikes[ch] || ch)
    .replace(/[‐‑‒–—−]/g, '-')
    .replace(/\s+/g, '');
}

function safeEqual(a, b) {
  const aa = Buffer.from(String(a));
  const bb = Buffer.from(String(b));

  return aa.length === bb.length &&
    aa.length > 0 &&
    crypto.timingSafeEqual(aa, bb);
}

function signServiceToken(exp) {
  const payload = Buffer
    .from(JSON.stringify({ role: 'service', exp }))
    .toString('base64url');

  const sig = crypto
    .createHmac('sha256', SERVICE_TOKEN_SECRET)
    .update(payload)
    .digest('base64url');

  return `${payload}.${sig}`;
}

function verifyServiceToken(req) {
  if (!SERVICE_TOKEN_SECRET) return false;

  const token = String(req.headers['x-service-token'] || '');
  const [payload, sig] = token.split('.');

  if (!payload || !sig) return false;

  const expected = crypto
    .createHmac('sha256', SERVICE_TOKEN_SECRET)
    .update(payload)
    .digest('base64url');

  if (!safeEqual(sig, expected)) return false;

  try {
    const data = JSON.parse(
      Buffer.from(payload, 'base64url').toString('utf8')
    );

    return data.role === 'service' && Number(data.exp) > Date.now();
  } catch {
    return false;
  }
}

function parseSupabaseError(text, status) {
  let details = null;

  try {
    details = JSON.parse(text);
  } catch {
    details = { message: text };
  }

  const error = new Error(
    details?.message ||
    details?.details ||
    `Supabase request failed with status ${status}`
  );

  error.status = status;
  error.code = String(details?.code || '');
  error.details = details;
  error.raw = text;

  return error;
}

function isUniqueViolation(error) {
  return (
    String(error?.code || '') === '23505' ||
    String(error?.message || '').includes('duplicate key value') ||
    String(error?.raw || '').includes('23505')
  );
}

async function sb(url, options = {}) {
  const response = await fetch(
    `${SUPABASE_URL}/rest/v1/${url}`,
    {
      ...options,
      headers: headers(options.headers || {})
    }
  );

  const text = await response.text();

  if (!response.ok) {
    throw parseSupabaseError(text, response.status);
  }

  if (response.status === 204 || !text) {
    return null;
  }

  return JSON.parse(text);
}

async function nextObjectNumber() {
  const year = new Date().getFullYear();
  const prefix = `P-${year}-`;

  const rows = await sb(
    `objects?select=object_number&object_number=like.${prefix}*&order=object_number.desc&limit=1`
  );

  const lastNumber = String(rows?.[0]?.object_number || '');
  const numericPart = Number(lastNumber.split('-').pop()) || 0;

  return `${prefix}${String(numericPart + 1).padStart(4, '0')}`;
}

async function getRow(id) {
  return (
    await sb(
      `objects?id=eq.${encodeURIComponent(id)}&select=*&limit=1`
    )
  )?.[0] || null;
}

async function patchRow(id, patch) {
  return (
    await sb(
      `objects?id=eq.${encodeURIComponent(id)}`,
      {
        method: 'PATCH',
        headers: { Prefer: 'return=representation' },
        body: JSON.stringify(patch)
      }
    )
  )?.[0] || null;
}

async function insertRow(row) {
  return (
    await sb(
      'objects',
      {
        method: 'POST',
        headers: { Prefer: 'return=representation' },
        body: JSON.stringify(row)
      }
    )
  )?.[0] || null;
}

/**
 * Generates the number on the server and retries when another phone
 * creates the same next number at exactly the same time.
 */
async function insertWithGeneratedObjectNumber(buildRow, maxAttempts = 25) {
  let lastError = null;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const objectNumber = await nextObjectNumber();

    try {
      const row = await insertRow(buildRow(objectNumber));
      return { row, objectNumber };
    } catch (error) {
      lastError = error;

      if (!isUniqueViolation(error)) {
        throw error;
      }

      // Another request won the race. Read the newest number and try again.
      await new Promise(resolve => setTimeout(resolve, 20 * attempt));
    }
  }

  const error = new Error(
    'Не вдалося автоматично присвоїти номер об’єкта. Спробуйте ще раз.'
  );

  error.cause = lastError;
  throw error;
}

function dbStatus(status) {
  const map = {
    new: 'new',
    call: 'new',
    measure_planned: 'measurement',
    measured: 'measurement',
    measurement: 'measurement',
    calculation: 'calculation',
    estimate_sent: 'calculation',
    approval: 'approval',
    contract: 'contract',
    install_planned: 'installation_planned',
    installation_planned: 'installation_planned',
    departure: 'installation_planned',
    installation: 'installation',
    completed: 'completed',
    paid: 'completed',
    review: 'completed',
    rejected: 'cancelled',
    cancelled: 'cancelled'
  };

  return map[String(status || 'new')] || 'new';
}

// POTOLOK MASTER 7.9.14.35 — personal card and customer estimate.
// Client cards are a read-only projection. Never expose a working room,
// supplier order, purchase amounts or internal notes in the client response.
const list35 = x => Array.isArray(x) ? x : [];
const text35 = x => typeof x === 'string' ? x : '';
const number35 = x => {
  const n = typeof x === 'number' ? x : Number(text35(x).trim().replace(/\s/g,'').replace(',','.'));
  return Number.isFinite(n) ? n : 0;
};
const money35 = value => Math.round(value * 100) / 100;
const sum35 = rows => money35(rows.reduce((n, row) => n + row.sum, 0));

function clientLine35(item) {
  return {
    name: text35(item?.name) || text35(item?.title) || text35(item?.label) || 'Позиція',
    unit: text35(item?.unit),
    qty: number35(item?.qty),
    price: number35(item?.price),
    sum: money35(number35(item?.sum))
  };
}

// Version 35 saves the lines generated by the same calculator as the customer PDF.
// Reject incomplete, mismatched or stale snapshots rather than quoting the base price.
function savedEstimate35(snapshot, rooms) {
  if (snapshot?.version !== 35 || snapshot.ready !== true || !Array.isArray(snapshot.rooms)
      || snapshot.rooms.length !== rooms.length || !Array.isArray(snapshot.materials)
      || !Number.isFinite(snapshot.total) || snapshot.total < 0) return null;
  const entries = new Map(snapshot.rooms.map(x => [x?.id, x]));
  if (entries.size !== rooms.length) return null;
  const totals = [];
  for (const room of rooms) {
    const entry = room?.id != null && entries.get(room.id);
    if (!entry || !Array.isArray(entry.rows) || !Number.isFinite(entry.calculated)
        || entry.calculated < 0) return null;
    entries.delete(room.id);
    const rows = entry.rows.map(clientLine35);
    const calculated = money35(entry.calculated);
    if (Math.abs(sum35(rows) - calculated) > 0.010001) return null;
    totals.push({rows, calculated});
  }
  const materials = snapshot.materials.map(clientLine35);
  const total = money35(snapshot.total);
  const check = money35(totals.reduce((n,r) => n + r.calculated, sum35(materials)));
  if (Math.abs(check - total) > 0.010001) return null;
  return {rooms: totals, materials, total};
}

function workLines35(items) {
  return list35(items).flatMap(item => {
    const qty = number35(item?.quantity);
    const price = number35(item?.price);
    if (qty <= 0 || price <= 0) return [];
    return [clientLine35({...item, qty, price, sum: qty * price})];
  });
}
function flatLine35(name, price) {
  return {name, qty: 1, unit: '', price, sum: price};
}

// Existing classic cards predate the estimate snapshot. 'calculated' on those
// records excludes additional work, finishing and discounts. Never substitute
// a classic price for an unconfirmed catalog quote.
function priorEstimate35(object, rooms) {
  const totals = [];
  for (const room of rooms) {
    if (!room || room.productionDraft4408?.dualPricing795?.mode === 'catalog') return null;
    const rows = list35(room.rows).map(item => {
      const sum = number35(item?.sum) || number35(item?.qty) * number35(item?.price);
      return clientLine35({...item, sum});
    }).filter(item => item.sum !== 0);
    let base = money35(number35(room.calculated) || sum35(rows));
    if (base < 0 || rows.some(item => item.sum < 0)) return null;
    if (!rows.length && base > 0) rows.push(flatLine35('Натяжна стеля', base));
    if (Math.abs(sum35(rows) - base) > 0.010001) return null;
    if (rooms.length === 1 && base > 0 && base < 5000) {
      rows.push(flatLine35('Доплата до мінімального замовлення', money35(5000 - base)));
      base = 5000;
    }
    const works = workLines35(room.additionalWorks4349 ?? room.additionalWorks);
    const finishing = workLines35(list35(room.finishingWorks?.items).filter(x => x?.enabled !== false));
    const c = room.productionDraft4408?.complexity12;
    const k = number35(c?.factor);
    if (c?.enabled === true && k > 1 && k <= 2) {
      const gross = money35(base + sum35(works));
      const extra = money35(money35(gross * k) - gross);
      if (extra) rows.push(flatLine35('Доплата за складність', extra));
      base = money35(base + extra);
    }
    const d = room.ceilingFinanceH12?.discount33;
    const value = money35(number35(d?.value));
    if (d?.enabled === true && value >= 0 && !(d.mode === 'percent' && value > 100)) {
      const gross = money35(base + sum35(works));
      const wanted = d.mode === 'percent' ? gross * value / 100
        : d.mode === 'target' ? gross - value : value;
      const discount = money35(Math.min(base, Math.max(0, wanted)));
      if (discount) rows.push(flatLine35('Індивідуальна знижка', -discount));
    }
    rows.push(...works, ...finishing);
    totals.push({rows, calculated:sum35(rows)});
  }
  const source = list35(object.objectMaterials4345).length ? object.objectMaterials4345
    : rooms.find(r => list35(r?.finishingWorks?.objectMaterials4345).length)?.finishingWorks.objectMaterials4345;
  const materials = workLines35(source);
  const total = rooms.length ? money35(totals.reduce((n,r) => n + r.calculated, sum35(materials)))
    : money35(number35(object.total));
  // Older add-ons can rely on local catalog data that isn't in the archive.
  if (rooms.length && number35(object.total) > 0 && Math.abs(total - number35(object.total)) > 0.010001) return null;
  return {rooms: totals, materials, total};
}

function clientMedia35(value, photo = false) {
  const url = text35(value).trim();
  if (photo && /^data:image\/(?:jpeg|png|webp|gif|jpg);base64,[A-Za-z0-9+/]+=*$/i.test(url)) return url;
  return /^(?:https?:\/\/|\/(?![\/\\]))/i.test(url) ? url : '';
}

function roomView35(room, price) {
  const plan = room?.planner;
  return {
    name: text35(room?.name) || text35(room?.roomName),
    area: number35(room?.area ?? room?.metrics?.area),
    perimeter: number35(room?.perimeter ?? room?.metrics?.perimeter),
    corners: number35(room?.corners),
    photo: clientMedia35(room?.photo, true),
    calculated: price?.calculated ?? null,
    rows: price?.rows ?? [],
    perimeterBindings: list35(room?.perimeterBindings).map(row => list35(row).map(text35)),
    planner: {
      points: list35(plan?.points).map(p => Array.isArray(p)
        ? [number35(p[0]),number35(p[1])] : [number35(p?.x),number35(p?.y)]),
      segments: list35(plan?.segments).map(number35),
      objects: list35(plan?.objects).map(o => ({
        type: text35(o?.type), label: text35(o?.label),
        x: number35(o?.x), y: number35(o?.y), rotation: number35(o?.rotation),
        length: number35(o?.length), width: number35(o?.width),
        requestedLength4379: number35(o?.requestedLength4379),
        __preliminaryPerimeterInsert4380: !!o?.__preliminaryPerimeterInsert4380
      }))
    }
  };
}

function publicView(object, objectNumber, status) {
  const service = object.serviceData || {};
  const source = list35(object.rooms);
  const estimate = object.clientEstimate35 != null
    ? savedEstimate35(object.clientEstimate35, source) : priorEstimate35(object,source);
  const rooms = source.map((r,i) => roomView35(r,estimate?.rooms[i]));
  return {
    objectNumber, status,
    clientName: text35(object.clientName),
    address: text35(object.address),
    date: text35(object.date),
    rooms,
    area: rooms.length ? rooms.reduce((sum,r) => sum + r.area, 0) : number35(object.area),
    perimeter: rooms.length ? rooms.reduce((sum,r) => sum + r.perimeter, 0) : number35(object.perimeter),
    estimateVersion: 35,
    estimateReady: !!estimate,
    total: estimate?.total ?? null,
    materials: estimate?.materials ?? [],
    schedule: list35(object.schedule).map(event => ({
      date: text35(event?.date), time: text35(event?.time),
      type: text35(event?.type), note: text35(event?.note)
    })),
    serviceData: {
      installDate: text35(service.installDate), installTime: text35(service.installTime),
      brigade: text35(service.brigade), advance: number35(service.advance),
      paid: number35(service.paid), contractUrl: clientMedia35(service.contractUrl)
    },
    savedAt: text35(object.savedAt) || new Date().toISOString()
  };
}

// Only serve a published card. Re-project legacy copies on read, without
// rewriting the archive or revealing any newer, unpublished project edits.
function publishedCard35(row) {
  const card = row.client_view;
  if (card.estimateVersion === 35) return card;
  const source = {...card};
  const archive = row.object_data;
  if (archive?.savedAt && archive.savedAt === card.savedAt
      && list35(archive.rooms).length === list35(card.rooms).length
      && list35(card.rooms).every((r,i) => r?.id && r.id === archive.rooms[i]?.id)) {
    source.objectMaterials4345 = archive.objectMaterials4345;
    source.total = archive.total;
  } else if (list35(card.rooms).length) {
    // The former public total was only the sum of the rooms' base amounts.
    delete source.total;
  }
  return publicView(source, card.objectNumber, card.status || row.status);
}

function baseFields(object, status) {
  return {
    client_name: object.clientName || null,
    client_phone: object.clientPhone || null,
    address: object.address || null,
    measurement_date: object.date || null,
    ceiling_height: Number(object.height || 0) || null,
    status: dbStatus(status),
    internal_comment: object.comment || null,
    object_data: object
  };
}

async function validateClient(objectNumber, accessKey) {
  const normalizedObjectNumber = normalizeCredential(objectNumber);
  const normalizedKey = normalizeCredential(accessKey);

  if (!normalizedObjectNumber || !normalizedKey) return null;

  const rows = await sb(
    `objects?object_number=eq.${encodeURIComponent(normalizedObjectNumber)}&select=*&limit=1`
  );

  const row = rows?.[0];

  if (!row) return null;

  return safeEqual(
    hashAccessKey(normalizedKey),
    String(row.access_key_hash || '')
  )
    ? row
    : null;
}

function hasPublishedClientView(row) {
  return !!(
    row &&
    row.client_view &&
    typeof row.client_view === 'object' &&
    String(row.client_view.objectNumber || '').trim()
  );
}

function stripSecretKey(object) {
  if (!object || typeof object !== 'object') return {};

  const { _clientAccessKey, ...safe } = object;
  return safe;
}

function sanitizeServiceRow(row) {
  return row
    ? {
        ...row,
        object_data: stripSecretKey(row.object_data)
      }
    : row;
}

// Review photos are compressed JPEGs; public reads only approved reviews.
function checkedReviewPhotos(value){
  if(value===undefined)return [];
  if(!Array.isArray(value)||value.length>5)throw Error('Максимум 5 фото.');
  return value.map(v=>{if(typeof v!=='string'||v.length>240000||!/^data:image\/jpeg;base64,[A-Za-z0-9+/]+={0,2}$/.test(v))throw Error('Некоректне фото.');const encoded=v.slice(23),bytes=Buffer.from(encoded,'base64');if(bytes.length<4||bytes.length>180000||bytes.toString('base64')!==encoded||bytes[0]!==255||bytes[1]!==216||bytes[bytes.length-2]!==255||bytes[bytes.length-1]!==217)throw Error('Некоректний JPEG.');return v;});
}
// REVIEW PHOTOS RP2 — optional public details, separate from object calculations.
function checkedReviewDetails(value={}) {
  const out={};
  for(const [key,max] of Object.entries({district:100,property_type:80,work_description:500})) {
    const v=value[key];
    if(v===undefined)continue;
    if(v!==null&&(typeof v!=='string'||v.trim().length>max))throw Error('Перевірте додаткові дані відгуку.');
    out[key]=typeof v==='string'?(v.trim()||null):null;
  }
  return out;
}
async function notifyReviewPhotos(photos) {
  if(!photos.length||!TELEGRAM_BOT_TOKEN||!TELEGRAM_CHAT_ID)return false;
  try {
    const form=new FormData();form.append('chat_id',TELEGRAM_CHAT_ID);
    const many=photos.length>1;
    if(many)form.append('media',JSON.stringify(photos.map((_,i)=>({type:'photo',media:`attach://photo${i}`, ...(i===0?{caption:'Фото до нового відгуку. Перевірте у Pixel.'}:{})}))));
    photos.forEach((v,i)=>form.append(many?`photo${i}`:'photo',new Blob([Buffer.from(v.slice(23),'base64')],{type:'image/jpeg'}),`review-${i+1}.jpg`));
    if(!many)form.append('caption','Фото до нового відгуку. Перевірте у Pixel.');
    const result=await fetch(`https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/${many?'sendMediaGroup':'sendPhoto'}`,{method:'POST',body:form,signal:AbortSignal.timeout(8000)});
    return result.ok;
  }catch{return false;}
}
const reviewUUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// Public website reviews live independently of Pixel objects.
function publicReview(review, source) {
  const rating = Number(review.rating);
  return { name: String(review.name || 'Клієнт').slice(0,80), text: String(review.text || '').slice(0,2000), rating: Number.isInteger(rating)&&rating>=1&&rating<=5?rating:0, createdAt: review.createdAt || review.created_at || null, date: review.date || '', source, ...(source==='website'?checkedReviewDetails(review):{}), ...(source==='website'&&reviewUUID.test(review.id||'')?{photos:Array.from({length:Math.min(5,Math.max(0,Number(review.photo_count)||0))},(_,i)=>`/api/objects?public=reviewPhoto&id=${review.id}&n=${i}`)}:{}) };
}
async function siteReviewRows(admin=false) {
  const fields = admin ? 'id,name,text,rating,status,created_at,photo_count,district,property_type,work_description' : 'id,name,text,rating,created_at,photo_count,district,property_type,work_description';
  const rows=[];
  for(let offset=0;;offset+=500){
    const batch=await sb(`site_reviews?select=${fields}${admin?'&status=neq.deleted':'&status=eq.approved'}&order=created_at.desc,id.desc&limit=500&offset=${offset}`);
    rows.push(...(batch||[])); if(!batch||batch.length<500)break;
  }
  return rows;
}

export default async function handler(req, res) {
  if (!SUPABASE_URL || !SUPABASE_SECRET_KEY) {
    return json(res, 500, {
      error: 'Supabase environment variables are missing'
    });
  }

  try {
    if (req.method === 'GET') {
      if (String(req.query?.public || '') === 'reviewPhoto') {
        const id=String(req.query.id||''),n=String(req.query.n||'');
        if(!reviewUUID.test(id)||! /^[0-4]$/.test(n))return json(res,404,{error:'Фото не знайдено.'});
        const rows=await sb(`site_reviews?id=eq.${id}&status=eq.approved&select=photos&limit=1`);
        const photo=rows?.[0]?.photos?.[Number(n)];
        if(!photo)return json(res,404,{error:'Фото не знайдено.'});
        let data;try{data=Buffer.from(checkedReviewPhotos([photo])[0].slice(23),'base64')}catch{return json(res,404,{error:'Фото не знайдено.'})}
        res.status(200);res.setHeader('Content-Type','image/jpeg');res.setHeader('X-Content-Type-Options','nosniff');res.setHeader('Cache-Control','private, no-store');return res.end(data);
      }
      if (String(req.query?.public || '') === 'reviews') {
        const websiteOnly=String(req.query?.source || '') === 'website';
        if(websiteOnly)res.setHeader('Cache-Control','private, no-store');
        const rows = websiteOnly ? [] : await sb(
          'objects?select=object_number,object_data&order=updated_at.desc'
        );

        const reviews = [];

        for (const row of rows || []) {
          const rowReviews = Array.isArray(row.object_data?.reviews)
            ? row.object_data.reviews
            : [];

          for (const review of rowReviews) {
            if (review.status === 'approved') {
              reviews.push(publicReview(review,'pixel'));
            }
          }
        }

        for (const review of await siteReviewRows()) reviews.push(publicReview(review,'website'));
        reviews.sort((a, b) =>
          String(b.createdAt || '').localeCompare(
            String(a.createdAt || '')
          )
        );

        return json(res, 200, { reviews });
      }

      return json(res, 401, {
        error: 'Приватні дані доступні лише у службовому розділі.'
      });
    }

    if (req.method === 'POST') {
      const body =
        typeof req.body === 'string'
          ? JSON.parse(req.body)
          : (req.body || {});

      const action = String(body.action || '');

      if (action === 'submitSiteReview') {
        const review = body.review || {};
        const name = typeof review.name === 'string' ? review.name.trim() : '';
        const text = typeof review.text === 'string' ? review.text.trim() : '';
        const rating = review.rating;
        let photos,details;try{photos=checkedReviewPhotos(review.photos);details=checkedReviewDetails(review)}catch(e){return json(res,400,{error:e.message})}
        if (body.website || body.consent !== true || !name || name.length > 80 || text.length < 5 || text.length > 2000 || !Number.isInteger(rating) || rating < 1 || rating > 5) {
          return json(res, 400, {error:'Перевірте ім’я, оцінку, текст відгуку та згоду.'});
        }
        // Vercel's platform IP header; fallback groups unknown addresses together.
        const ip = String(req.headers['x-vercel-forwarded-for'] || req.socket?.remoteAddress || 'unknown').split(',')[0].trim().slice(0,128);
        const ipHash = crypto.createHmac('sha256', SERVICE_TOKEN_SECRET || SUPABASE_SECRET_KEY).update(ip).digest('hex');
        const accepted = await sb('rpc/submit_site_review_rp2', {method:'POST',body:JSON.stringify({p_name:name,p_text:text,p_rating:rating,p_ip_hash:ipHash,p_photos:photos,p_district:details.district??null,p_property_type:details.property_type??null,p_work_description:details.work_description??null})});
        if (accepted !== true) return json(res,429,{error:'Забагато відгуків за короткий час. Спробуйте пізніше.'});
        await notifyTelegram(['⭐ Новий відгук із сайту (без об’єкта)', name, `${rating}/5`, `Фото: ${photos.length}`, details.district||'',details.property_type||'',details.work_description||'',text, 'Перевірте відгук у Pixel → Адмін → Всі відгуки.'].filter(Boolean).join('\n'));
        if(photos.length)await notifyReviewPhotos(photos);
        return json(res,201,{ok:true});
      }
      if (action === 'editSiteReviewDetails') {
        if(!verifyServiceToken(req))return json(res,401,{error:'Немає службового доступу.'});
        const id=String(body.reviewId||'');if(!reviewUUID.test(id))return json(res,400,{error:'Некоректний відгук.'});
        let patch;try{patch=checkedReviewDetails(body.details||{});if(body.photos!==undefined){patch.photos=checkedReviewPhotos(body.photos);if(patch.photos.length&&body.consent!==true)return json(res,400,{error:'Потрібна згода на публікацію фото.'});}}catch(e){return json(res,400,{error:e.message})}
        if(!Object.keys(patch).length)return json(res,400,{error:'Немає змін.'});
        const rows=await sb(`site_reviews?id=eq.${id}&status=neq.deleted`,{method:'PATCH',headers:{Prefer:'return=representation'},body:JSON.stringify(patch)});
        return rows?.length?json(res,200,{ok:true}):json(res,404,{error:'Відгук не знайдено.'});
      }
      if (['serviceReviewPhotos','appendReviewPhotos','clearReviewPhotos'].includes(action)) {
        if(!verifyServiceToken(req))return json(res,401,{error:'Немає службового доступу.'});
        const id=String(body.reviewId||'');if(!reviewUUID.test(id))return json(res,400,{error:'Некоректний відгук.'});
        if(action==='serviceReviewPhotos'){const rows=await sb(`site_reviews?id=eq.${id}&status=neq.deleted&select=photos&limit=1`);if(!rows?.length)return json(res,404,{error:'Відгук не знайдено.'});return json(res,200,{photos:rows[0].photos||[]})}
        if(action==='appendReviewPhotos'){let photos;try{photos=checkedReviewPhotos(body.photos)}catch(e){return json(res,400,{error:e.message})}if(body.consent!==true||!photos.length)return json(res,400,{error:'Потрібна згода на публікацію фото.'});const ok=await sb('rpc/append_site_review_photos',{method:'POST',body:JSON.stringify({p_id:id,p_photos:photos})});return ok===true?json(res,200,{ok:true}):json(res,409,{error:'Ліміт 5 фото або відгук не знайдено.'})}
        const rows=await sb(`site_reviews?id=eq.${id}&status=neq.deleted`,{method:'PATCH',headers:{Prefer:'return=representation'},body:JSON.stringify({photos:[]})});return rows?.length?json(res,200,{ok:true}):json(res,404,{error:'Відгук не знайдено.'});
      }
      if (action === 'serviceSiteReviews' || action === 'moderateSiteReview') {
        if (!verifyServiceToken(req)) return json(res,401,{error:'Немає службового доступу.'});
        if(action === 'serviceSiteReviews') return json(res,200,{reviews:await siteReviewRows(true)});
        const id=String(body.reviewId||''), status=String(body.status||'');
        if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)||!['approved','pending','rejected','deleted'].includes(status)) return json(res,400,{error:'Некоректний відгук або статус.'});
        const rows=await sb(`site_reviews?id=eq.${encodeURIComponent(id)}`,{method:'PATCH',headers:{Prefer:'return=representation'},body:JSON.stringify({status})});
        if(!rows?.length)return json(res,404,{error:'Відгук не знайдено.'});
        return json(res,200,{ok:true});
      }

      if (action === 'serviceLogin') {
        if (!SERVICE_PIN || !SERVICE_TOKEN_SECRET) {
          return json(res, 500, {
            error:
              'SERVICE_PIN або SERVICE_TOKEN_SECRET не налаштовано'
          });
        }

        if (!safeEqual(String(body.pin || ''), SERVICE_PIN)) {
          return json(res, 401, {
            error: 'Невірний PIN-код'
          });
        }

        return json(res, 200, {
          token: signServiceToken(
            Date.now() + 12 * 60 * 60 * 1000
          )
        });
      }

      if (action === 'serviceList') {
        if (!verifyServiceToken(req)) {
          return json(res, 401, {
            error:
              'Службова сесія завершена. Увійдіть знову.'
          });
        }

        const rows =
          (await sb(
            'objects?select=*&order=updated_at.desc'
          )) || [];

        return json(res, 200, {
          objects: rows.map(sanitizeServiceRow)
        });
      }

      if (action === 'clientLogin') {
        const row = await validateClient(
          body.objectNumber,
          body.accessKey
        );

        if (!row || !hasPublishedClientView(row)) {
          return json(res, 401, {
            error:
              'Невірний номер об’єкта або ключ доступу.'
          });
        }

        return json(res, 200, {
          object: publishedCard35(row)
        });
      }

      if (action === 'submitReview') {
        const row = await validateClient(
          body.objectNumber,
          body.accessKey
        );

        if (!row) {
          return json(res, 401, {
            error:
              'Невірний номер об’єкта або ключ доступу.'
          });
        }

        const review = body.review || {};
        const text = String(review.text || '').trim();

        if (text.length < 5) {
          return json(res, 400, {
            error: 'Відгук занадто короткий.'
          });
        }

        const object =
          row.object_data &&
          typeof row.object_data === 'object'
            ? row.object_data
            : {};

        const reviews = Array.isArray(object.reviews)
          ? object.reviews
          : [];

        const newReview = {
          id: `rev_${Date.now()}_${crypto
            .randomBytes(3)
            .toString('hex')}`,
          name: String(
            review.name ||
            object.clientName ||
            'Клієнт'
          ).slice(0, 80),
          text: text.slice(0, 2000),
          rating: Math.max(
            1,
            Math.min(5, Number(review.rating || 5))
          ),
          status: 'pending',
          createdAt: new Date().toISOString(),
          date: new Date().toLocaleDateString('uk-UA')
        };

        reviews.push(newReview);

        await patchRow(row.id, {
          object_data: {
            ...object,
            reviews
          }
        });

        const stars =
          '⭐'.repeat(newReview.rating) +
          '☆'.repeat(5 - newReview.rating);

        await notifyTelegram([
          '⭐ Новий відгук',
          '',
          `📄 Об’єкт: ${row.object_number || '—'}`,
          `👤 ${newReview.name}`,
          `📍 ${object.address || 'Адресу не вказано'}`,
          `${stars} (${newReview.rating}/5)`,
          '',
          `💬 ${newReview.text}`,
          '',
          'Відкрийте розділ «Адмін» у Pixel, щоб опублікувати або відхилити відгук.'
        ].join('\n'));

        return json(res, 201, { ok: true });
      }

      const cloudId = String(body.cloudId || '').trim();

      const protectedActions = [
        'updateStatus',
        'clientData',
        'regenerateAccessKey',
        'addScheduleEvent',
        'deleteScheduleEvent',
        'serviceUpdate',
        'moderateReview',
        'submitFeedback',
        'moderateFeedback',
        'serviceClientView'
      ];

      if (
        protectedActions.includes(action) &&
        !verifyServiceToken(req)
      ) {
        return json(res, 401, {
          error: 'Немає службового доступу.'
        });
      }

      if (
        [
          'updateStatus',
          'clientData',
          'regenerateAccessKey',
          'addScheduleEvent',
          'deleteScheduleEvent',
          'serviceUpdate',
          'moderateReview',
          'submitFeedback',
          'moderateFeedback',
          'serviceClientView'
        ].includes(action)
      ) {
        if (!cloudId) {
          return json(res, 400, {
            error: 'cloudId is required'
          });
        }

        const current = await getRow(cloudId);

        if (!current) {
          return json(res, 404, {
            error: 'Object not found'
          });
        }

        const object = stripSecretKey(
          current.object_data &&
          typeof current.object_data === 'object'
            ? current.object_data
            : {}
        );

        if (action === 'updateStatus') {
          const nextStatus = String(body.status || 'new');
          const next = {
            ...object,
            cloudStatus: nextStatus
          };

          return json(res, 200, {
            object: await patchRow(cloudId, {
              status: dbStatus(nextStatus),
              object_data: next,
              client_view: hasPublishedClientView(current)
                ? publicView(
                    next,
                    current.object_number,
                    nextStatus
                  )
                : {}
            })
          });
        }

        if (action === 'clientData') {
          return json(res, 200, {
            objectNumber: current.object_number,
            published: hasPublishedClientView(current)
          });
        }

        if (action === 'serviceClientView') {
          if (!hasPublishedClientView(current)) {
            return json(res, 404, {
              error:
                'Особисту картку ще не створено.'
            });
          }

          return json(res, 200, {
            object: publishedCard35(current)
          });
        }

        if (action === 'regenerateAccessKey') {
          const key = makeAccessKey();
          const next = stripSecretKey(object);

          const row = await patchRow(cloudId, {
            access_key_hash: hashAccessKey(key),
            object_data: next,
            client_view: publicView(
              next,
              current.object_number,
              next.cloudStatus ||
                current.status ||
                'new'
            )
          });

          return json(res, 200, {
            objectNumber: current.object_number,
            accessKey: key,
            object: sanitizeServiceRow(row)
          });
        }

        if (action === 'addScheduleEvent') {
          const event = body.event;

          if (!event?.date) {
            return json(res, 400, {
              error: 'Valid event is required'
            });
          }

          const next = {
            ...object,
            schedule: [
              ...(
                Array.isArray(object.schedule)
                  ? object.schedule
                  : []
              ),
              event
            ]
          };

          const row = await patchRow(cloudId, {
            object_data: next,
            client_view: hasPublishedClientView(current)
              ? publicView(
                  next,
                  current.object_number,
                  next.cloudStatus || current.status
                )
              : {}
          });

          return json(res, 200, { object: row });
        }

        if (action === 'deleteScheduleEvent') {
          const next = {
            ...object,
            schedule: (
              Array.isArray(object.schedule)
                ? object.schedule
                : []
            ).filter(
              event =>
                String(event.id) !==
                String(body.eventId || '')
            )
          };

          const row = await patchRow(cloudId, {
            object_data: next,
            client_view: hasPublishedClientView(current)
              ? publicView(
                  next,
                  current.object_number,
                  next.cloudStatus || current.status
                )
              : {}
          });

          return json(res, 200, { object: row });
        }

        if (action === 'serviceUpdate') {
          const next = {
            ...object,
            serviceData: {
              ...(object.serviceData || {}),
              ...(body.serviceData || {})
            }
          };

          const row = await patchRow(cloudId, {
            object_data: next,
            client_view: hasPublishedClientView(current)
              ? publicView(
                  next,
                  current.object_number,
                  next.cloudStatus || current.status
                )
              : {}
          });

          return json(res, 200, { object: row });
        }

        if (action === 'moderateReview') {
          const reviews = (
            Array.isArray(object.reviews)
              ? object.reviews
              : []
          )
            .map(review =>
              String(review.id) ===
              String(body.reviewId)
                ? {
                    ...review,
                    status: String(
                      body.status || 'pending'
                    )
                  }
                : review
            )
            .filter(
              review => review.status !== 'deleted'
            );

          return json(res, 200, {
            object: await patchRow(cloudId, {
              object_data: {
                ...object,
                reviews
              }
            })
          });
        }

        if (action === 'submitFeedback') {
          const feedback = body.feedback || {};
          const text = String(feedback.text || '').trim();

          if (text.length < 3) {
            return json(res, 400, {
              error: 'Опишіть побажання або проблему детальніше.'
            });
          }

          const feedbackItems = Array.isArray(object.feedbackItems)
            ? object.feedbackItems
            : [];

          const item = {
            id: `fb_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
            text: text.slice(0, 3000),
            section: String(feedback.section || 'Інше').slice(0, 80),
            priority: String(feedback.priority || 'Побажання').slice(0, 80),
            rating: Math.max(0, Math.min(5, Number(feedback.rating || 0))),
            status: 'new',
            createdAt: new Date().toISOString()
          };

          feedbackItems.unshift(item);

          const row = await patchRow(cloudId, {
            object_data: {
              ...object,
              feedbackItems
            }
          });

          await notifyTelegram([
            '💡 Нове побажання',
            '',
            `📄 Об’єкт: ${current.object_number || '—'}`,
            `👤 ${object.clientName || 'Користувач Pixel'}`,
            `📍 ${object.address || 'Адресу не вказано'}`,
            `📂 Розділ: ${item.section}`,
            `⚠️ Важливість: ${item.priority}`,
            item.rating ? `⭐ Оцінка Pixel: ${item.rating}/5` : '',
            '',
            `💬 ${item.text}`
          ].filter(Boolean).join('\n'));

          return json(res, 201, {
            ok: true,
            item,
            object: sanitizeServiceRow(row)
          });
        }

        if (action === 'moderateFeedback') {
          const feedbackItems = (
            Array.isArray(object.feedbackItems)
              ? object.feedbackItems
              : []
          )
            .map(item =>
              String(item.id) === String(body.feedbackId)
                ? {
                    ...item,
                    status: String(body.status || 'read')
                  }
                : item
            )
            .filter(item => item.status !== 'deleted');

          return json(res, 200, {
            object: await patchRow(cloudId, {
              object_data: {
                ...object,
                feedbackItems
              }
            })
          });
        }
      }

      const object = body.object;

      if (!object || typeof object !== 'object') {
        return json(res, 400, {
          error: 'object is required'
        });
      }

      const mode = action || 'publishClient';
      const status = String(
        body.status ||
        object.cloudStatus ||
        'new'
      );

      if (mode === 'historySave') {
        if (cloudId) {
          const current = await getRow(cloudId);

          if (!current) {
            return json(res, 404, {
              error: 'Object not found'
            });
          }

          const objectNumber =
            current.object_number ||
            await nextObjectNumber();

          const updated = {
            ...stripSecretKey(object),
            objectNumber,
            reviews: current.object_data?.reviews || []
          };

          const row = await patchRow(cloudId, {
            ...baseFields(updated, status),
            client_view: hasPublishedClientView(current)
              ? publicView(
                  updated,
                  objectNumber,
                  status
                )
              : {}
          });

          return json(res, 200, {
            created: false,
            published: hasPublishedClientView(row),
            object: row
          });
        }

        const key = makeAccessKey();

        const inserted =
          await insertWithGeneratedObjectNumber(
            objectNumber => {
              const updated = {
                ...stripSecretKey(object),
                objectNumber
              };

              return {
                object_number: objectNumber,
                access_key_hash: hashAccessKey(key),
                ...baseFields(updated, status),
                client_view: {}
              };
            }
          );

        return json(res, 201, {
          created: true,
          published: false,
          object: inserted.row
        });
      }

      if (mode === 'publishClient') {
        if (cloudId) {
          const current = await getRow(cloudId);

          if (!current) {
            return json(res, 404, {
              error: 'Object not found'
            });
          }

          const objectNumber =
            current.object_number ||
            await nextObjectNumber();

          const firstPublication =
            !hasPublishedClientView(current);

          const key = firstPublication
            ? makeAccessKey()
            : '';

          const updated = {
            ...stripSecretKey(object),
            objectNumber,
            reviews:
              current.object_data?.reviews ||
              object.reviews ||
              [],
            serviceData:
              current.object_data?.serviceData ||
              object.serviceData ||
              {}
          };

          const row = await patchRow(cloudId, {
            ...baseFields(updated, status),
            ...(firstPublication
              ? {
                  access_key_hash:
                    hashAccessKey(key)
                }
              : {}),
            client_view: publicView(
              updated,
              objectNumber,
              status
            )
          });

          return json(res, 200, {
            created: false,
            published: true,
            accessKey: firstPublication
              ? key
              : undefined,
            object: sanitizeServiceRow(row)
          });
        }

        const key = makeAccessKey();

        const inserted =
          await insertWithGeneratedObjectNumber(
            objectNumber => {
              const updated = {
                ...stripSecretKey(object),
                objectNumber
              };

              return {
                object_number: objectNumber,
                access_key_hash:
                  hashAccessKey(key),
                ...baseFields(updated, status),
                client_view: publicView(
                  updated,
                  objectNumber,
                  status
                )
              };
            }
          );

        return json(res, 201, {
          created: true,
          published: true,
          accessKey: key,
          object: sanitizeServiceRow(inserted.row)
        });
      }

      return json(res, 400, {
        error: 'Unknown action'
      });
    }

    if (req.method === 'DELETE') {
      if (!verifyServiceToken(req)) {
        return json(res, 401, {
          error: 'Немає службового доступу.'
        });
      }

      const id = String(req.query?.id || '').trim();

      if (!id) {
        return json(res, 400, {
          error: 'id is required'
        });
      }

      await sb(
        `objects?id=eq.${encodeURIComponent(id)}`,
        { method: 'DELETE' }
      );

      return json(res, 200, { ok: true });
    }

    res.setHeader('Allow', 'GET, POST, DELETE');

    return json(res, 405, {
      error: 'Method not allowed'
    });
  } catch (error) {
    console.error('objects API error:', error);

    if (isUniqueViolation(error)) {
      return json(res, 409, {
        error:
          'Номер об’єкта вже зайнятий. Спробуйте зберегти ще раз.'
      });
    }

    return json(res, 500, {
      error:
        error.message ||
        'Server error'
    });
  }
      }
