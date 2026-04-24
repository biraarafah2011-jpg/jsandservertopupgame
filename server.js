/**
 * BIRAZZ TOP UP - SERVER (Railway)
 * Supplier: Apigames.id
 * Deploy ke: https://railway.app
 */

const express = require('express');
const cors    = require('cors');
const crypto  = require('crypto');
const axios   = require('axios');
const QRCode  = require('qrcode');

const app = express();
app.use(cors());
app.use(express.json());

// ================================================================
// CONFIG — isi di Railway → Variables
// ================================================================
const C = {
  // --- APIGAMES.ID ---
  // Daftar di: https://apigames.id → login → menu API
  APIGAMES_MERCHANT_ID : process.env.APIGAMES_MERCHANT_ID || 'ISI_MERCHANT_ID_APIGAMES',
  APIGAMES_SECRET      : process.env.APIGAMES_SECRET      || 'ISI_SECRET_KEY_APIGAMES',
  APIGAMES_URL         : 'https://apigames.id/api/v1',

  // --- QRIS STATIS ---
  QRIS_STRING : process.env.QRIS_STRING || '00020101021126760024ID.CO.SPEEDCASH.MERCHANT01189360081530002550510215ID10250025505110303UKE51440014ID.CO.QRIS.WWW0215ID10254497151980303UKE5204597853033605802ID5914ARAFSKY STUDIO6004PALU61059423962410509S347902350117202603311526245270703A016304CC43',

  // --- TASKER SECRET ---
  TASKER_SECRET : process.env.TASKER_SECRET || 'birazz_rahasia_123',

  // --- NAMA TOKO ---
  STORE_NAME : process.env.STORE_NAME || 'Birazz Top Up',
};
// ================================================================

const orders  = {};
const pending = {};

// ── STATUS ──
app.get('/api/status', (req, res) => {
  res.json({ status: 'online', store: C.STORE_NAME });
});

// ── PRODUK DARI APIGAMES ──
app.get('/api/products', async (req, res) => {
  try {
    const sign = md5(C.APIGAMES_MERCHANT_ID + C.APIGAMES_SECRET);
    const r = await axios.post(`${C.APIGAMES_URL}/product/list`, {
      merchant_id : C.APIGAMES_MERCHANT_ID,
      sign,
    });

    // Apigames mengembalikan array produk
    const raw = r.data.data || r.data.products || [];

    const kw = ['free fire','mobile legend','pubg','genshin','valorant','honor of kings',
                 'efootball','call of duty','clash of clans','clash royale','honkai','league'];

    const list = raw
      .filter(p => {
        const name = (p.product_name || p.name || '').toLowerCase();
        const cat  = (p.category || p.game || '').toLowerCase();
        return kw.some(k => name.includes(k) || cat.includes(k));
      })
      .map(p => ({
        buyer_sku_code : p.product_code || p.code || p.id,
        brand          : p.game_name    || p.category || p.brand || 'Game',
        product_name   : p.product_name || p.name,
        price          : Number(p.price  || p.sell_price || 0),
      }))
      .filter(p => p.price > 0);

    res.json({ success: true, data: list });
  } catch (e) {
    console.log('⚠️  Apigames gagal, pakai dummy:', e.message);
    res.json({ success: true, data: dummyProducts() });
  }
});

// ── BUAT ORDER + QR ──
app.post('/api/create-order', async (req, res) => {
  const { product_code, game_id, server_id, customer_name, customer_phone, amount, product_name } = req.body;
  if (!product_code || !game_id || !amount)
    return res.status(400).json({ success: false, message: 'Data tidak lengkap' });

  const order_id = 'BRZ' + Date.now();

  // Nominal unik per order supaya bisa dicocokkan dari notif HP
  let nominalKey = String(amount);
  let offset = 0;
  while (pending[nominalKey]) {
    offset++;
    nominalKey = String(Number(amount) + offset);
  }

  const qrImage = await QRCode.toDataURL(C.QRIS_STRING, {
    width: 300, margin: 2,
    color: { dark: '#0c0c0c', light: '#ffffff' }
  });

  orders[order_id] = {
    order_id, product_code, game_id,
    server_id    : server_id || '',
    customer_name, customer_phone,
    amount, product_name,
    nominal_key  : nominalKey,
    status       : 'pending',
    created_at   : new Date(),
  };
  pending[nominalKey] = order_id;

  console.log(`📦 ORDER: ${order_id} | ${product_name} | ID: ${game_id} | Rp${Number(nominalKey).toLocaleString('id-ID')}`);

  res.json({
    success: true,
    data: {
      order_id,
      qr_image        : qrImage,
      amount          : Number(nominalKey),
      amount_original : amount,
      offset,
      store_name      : C.STORE_NAME,
    }
  });
});

// ── WEBHOOK TASKER (notif BCA Blu masuk) ──
app.post('/webhook/notif', async (req, res) => {
  const { secret, text, amount: amountRaw } = req.body;

  if (secret !== C.TASKER_SECRET) {
    console.log('⚠️  Webhook ditolak: secret salah');
    return res.status(403).json({ success: false });
  }

  console.log(`📲 NOTIF MASUK: "${text}"`);

  // Parse nominal — format notif BCA Blu: "Terima Rp20.000 dari ..."
  let nominal = amountRaw;
  if (!nominal && text) {
    const m = text.match(/Rp[\s.]*([\d.,]+)/i);
    if (m) nominal = parseInt(m[1].replace(/\./g,'').replace(/,/g,''));
  }

  if (!nominal) {
    console.log('❌ Gagal parse nominal dari notif');
    return res.json({ success: false, message: 'Nominal tidak ditemukan' });
  }

  console.log(`💰 Nominal: Rp${Number(nominal).toLocaleString('id-ID')}`);

  const orderId = pending[String(nominal)];
  if (!orderId) {
    console.log(`⚠️  Tidak ada order untuk nominal ini (mungkin transfer manual)`);
    return res.json({ success: false, message: 'Order tidak ditemukan' });
  }

  console.log(`✅ Cocok dengan order: ${orderId} → proses top up Apigames...`);
  delete pending[String(nominal)];
  await prosesTopUp(orderId);
  res.json({ success: true });
});

// ── CEK STATUS ORDER ──
app.get('/api/order/:id', (req, res) => {
  const o = orders[req.params.id];
  if (!o) return res.status(404).json({ success: false });
  res.json({ success: true, data: {
    order_id     : o.order_id,
    status       : o.status,
    product_name : o.product_name,
    game_id      : o.game_id,
    amount       : o.amount,
    sn           : o.sn     || null,
    message      : o.message || null,
  }});
});

// ── PROSES TOP UP KE APIGAMES ──
async function prosesTopUp(orderId) {
  const o = orders[orderId];
  if (!o) return;
  o.status = 'processing';

  try {
    const sign = md5(C.APIGAMES_MERCHANT_ID + C.APIGAMES_SECRET + orderId);

    // Target: user_id saja, atau user_id|zone_id untuk ML
    const target = o.server_id
      ? `${o.game_id}|${o.server_id}`
      : o.game_id;

    const r = await axios.post(`${C.APIGAMES_URL}/transaction/create`, {
      merchant_id  : C.APIGAMES_MERCHANT_ID,
      product_code : o.product_code,
      target,
      ref_id       : orderId,
      sign,
    });

    const d = r.data;

    // Apigames: status 'success' atau 'pending'
    if (d.status === 'success' || d.data?.status === 'success') {
      o.status = 'success';
      o.sn     = d.sn || d.data?.sn || d.data?.serial || '-';
      console.log(`✅ TOP UP BERHASIL: ${orderId} | SN: ${o.sn}`);
    } else if (d.status === 'pending' || d.data?.status === 'pending') {
      // Apigames kadang pending dulu, kita cek ulang 30 detik lagi
      console.log(`⏳ TOP UP PENDING: ${orderId} — akan dicek ulang...`);
      setTimeout(() => checkTopUpStatus(orderId, d.data?.trx_id || orderId), 30000);
    } else {
      o.status  = 'failed';
      o.message = d.message || d.data?.message || 'Transaksi gagal';
      console.log(`❌ TOP UP GAGAL: ${o.message}`);
    }
  } catch (e) {
    o.status  = 'failed';
    o.message = e.response?.data?.message || e.message;
    console.log(`❌ ERROR APIGAMES: ${o.message}`);
  }
}

// Cek ulang status jika pending
async function checkTopUpStatus(orderId, trxId) {
  const o = orders[orderId];
  if (!o || o.status === 'success') return;
  try {
    const sign = md5(C.APIGAMES_MERCHANT_ID + C.APIGAMES_SECRET + trxId);
    const r = await axios.post(`${C.APIGAMES_URL}/transaction/status`, {
      merchant_id : C.APIGAMES_MERCHANT_ID,
      trx_id      : trxId,
      sign,
    });
    const d = r.data;
    if (d.status === 'success' || d.data?.status === 'success') {
      o.status = 'success';
      o.sn     = d.sn || d.data?.sn || '-';
      console.log(`✅ TOP UP CONFIRMED (retry): ${orderId}`);
    } else {
      o.status  = 'failed';
      o.message = d.message || 'Timeout';
      console.log(`❌ TOP UP GAGAL (retry): ${o.message}`);
    }
  } catch (e) {
    o.status  = 'failed';
    o.message = e.message;
  }
}

function md5(str) { return crypto.createHash('md5').update(str).digest('hex'); }

// Produk dummy — dipakai saat Apigames belum disetup
function dummyProducts() {
  return [
    { buyer_sku_code:'ff-100',   brand:'Free Fire',       product_name:'100 Diamond',    price:15000 },
    { buyer_sku_code:'ff-310',   brand:'Free Fire',       product_name:'310 Diamond',    price:43000 },
    { buyer_sku_code:'ff-520',   brand:'Free Fire',       product_name:'520 Diamond',    price:71000 },
    { buyer_sku_code:'ff-1060',  brand:'Free Fire',       product_name:'1060 Diamond',   price:141000 },
    { buyer_sku_code:'ml-86',    brand:'Mobile Legends',  product_name:'86 Diamonds',    price:20000 },
    { buyer_sku_code:'ml-172',   brand:'Mobile Legends',  product_name:'172 Diamonds',   price:39000 },
    { buyer_sku_code:'ml-257',   brand:'Mobile Legends',  product_name:'257 Diamonds',   price:57000 },
    { buyer_sku_code:'ml-514',   brand:'Mobile Legends',  product_name:'514 Diamonds',   price:112000 },
    { buyer_sku_code:'ml-1024',  brand:'Mobile Legends',  product_name:'1024 Diamonds',  price:220000 },
    { buyer_sku_code:'pubg-60',  brand:'PUBG Mobile',     product_name:'60 UC',          price:16000 },
    { buyer_sku_code:'pubg-325', brand:'PUBG Mobile',     product_name:'325 UC',         price:78000 },
    { buyer_sku_code:'pubg-660', brand:'PUBG Mobile',     product_name:'660 UC',         price:153000 },
    { buyer_sku_code:'gi-60',    brand:'Genshin Impact',  product_name:'60 Crystals',    price:16000 },
    { buyer_sku_code:'gi-300',   brand:'Genshin Impact',  product_name:'300 Crystals',   price:74000 },
    { buyer_sku_code:'val-125',  brand:'Valorant',        product_name:'125 VP',         price:14000 },
    { buyer_sku_code:'val-650',  brand:'Valorant',        product_name:'650 VP',         price:70000 },
    { buyer_sku_code:'hok-100',  brand:'Honor of Kings',  product_name:'100 Tokens',     price:15000 },
    { buyer_sku_code:'cod-80',   brand:'Call of Duty',    product_name:'80 CP',          price:14000 },
    { buyer_sku_code:'cod-400',  brand:'Call of Duty',    product_name:'400 CP',         price:63000 },
    { buyer_sku_code:'coc-80',   brand:'Clash of Clans',  product_name:'80 Gems',        price:14000 },
  ];
}

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`🚀 Birazz Top Up | Apigames.id | Port ${PORT}`));
