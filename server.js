/**
 * BIRAZZ TOP UP - SERVER (Railway)
 * Deploy ke Railway: https://railway.app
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
// CONFIG — ISI DI RAILWAY ENVIRONMENT VARIABLES
// Railway Dashboard → project → Variables → tambah semua ini
// ================================================================
const C = {
  DIGIFLAZZ_USERNAME : process.env.DIGIFLAZZ_USERNAME  || 'ISI_DI_RAILWAY_ENV',
  DIGIFLAZZ_API_KEY  : process.env.DIGIFLAZZ_API_KEY   || 'ISI_DI_RAILWAY_ENV',
  DIGIFLAZZ_URL      : 'https://api.digiflazz.com/v1',

  // String QRIS statis kamu (dari decode QR BCA Blu / Interactive QRIS)
  // Decode di: https://zxing.org/w/decode.jspx
  QRIS_STRING        : process.env.QRIS_STRING          || '00020101021126760024ID.CO.SPEEDCASH.MERCHANT01189360081530002550510215ID10250025505110303UKE51440014ID.CO.QRIS.WWW0215ID10254497151980303UKE5204597853033605802ID5914ARAFSKY STUDIO6004PALU61059423962410509S347902350117202603311526245270703A016304CC43',

  // Secret untuk Tasker (bebas, asal sama di Tasker & sini)
  TASKER_SECRET      : process.env.TASKER_SECRET        || 'birazz_rahasia_123',

  // Nama toko
  STORE_NAME         : process.env.STORE_NAME           || 'Birazz Top Up',
};
// ================================================================

// Simpan order di memory
const orders  = {};
const pending = {}; // nominal → order_id

// ── STATUS ──
app.get('/api/status', (req, res) => {
  res.json({ status: 'online', store: C.STORE_NAME });
});

// ── PRODUK ──
app.get('/api/products', async (req, res) => {
  try {
    const sign = md5(C.DIGIFLAZZ_USERNAME + C.DIGIFLAZZ_API_KEY + 'pricelist');
    const r = await axios.post(`${C.DIGIFLAZZ_URL}/price-list`, {
      cmd: 'prepaid', username: C.DIGIFLAZZ_USERNAME, sign,
    });
    const kw = ['mobile legend','free fire','pubg','genshin','valorant','honor of kings','clash of clans'];
    const list = r.data.data.filter(p => {
      const b = (p.brand||'').toLowerCase();
      const c = (p.category||'').toLowerCase();
      return kw.some(k => b.includes(k)||c.includes(k)) && p.buyer_product_status === true;
    });
    res.json({ success: true, data: list });
  } catch (e) {
    res.json({ success: true, data: dummyProducts() });
  }
});

// ── BUAT ORDER + GENERATE QR ──
app.post('/api/create-order', async (req, res) => {
  const { product_code, game_id, server_id, customer_name, customer_phone, amount, product_name } = req.body;
  if (!product_code || !game_id || !amount)
    return res.status(400).json({ success: false, message: 'Data tidak lengkap' });

  const order_id = 'BRZ' + Date.now();

  // Nominal unik: jika ada 2 order nominal sama, +1 agar bisa dibedakan dari notif
  let nominalKey = String(amount);
  let offset = 0;
  while (pending[nominalKey]) {
    offset++;
    nominalKey = String(Number(amount) + offset);
  }

  // Generate QR dari QRIS statis kamu
  const qrImage = await QRCode.toDataURL(C.QRIS_STRING, {
    width: 300, margin: 2,
    color: { dark: '#0f0f1a', light: '#ffffff' }
  });

  orders[order_id] = {
    order_id, product_code, game_id, server_id: server_id||'',
    customer_name, customer_phone, amount, product_name,
    nominal_key: nominalKey, status: 'pending', created_at: new Date(),
  };
  pending[nominalKey] = order_id;

  console.log(`📦 ORDER: ${order_id} | ${product_name} | ${game_id} | Rp${Number(nominalKey).toLocaleString('id-ID')}`);

  res.json({
    success: true,
    data: {
      order_id,
      qr_image       : qrImage,
      amount         : Number(nominalKey),
      amount_original: amount,
      offset,
      store_name     : C.STORE_NAME,
    }
  });
});

// ── WEBHOOK DARI TASKER (notif BCA Blu) ──
app.post('/webhook/notif', async (req, res) => {
  const { secret, text, amount: amountRaw } = req.body;

  if (secret !== C.TASKER_SECRET) {
    console.log('⚠️  Webhook ditolak: secret salah');
    return res.status(403).json({ success: false });
  }

  console.log(`📲 NOTIF: "${text}"`);

  // Parse nominal dari teks notif BCA Blu
  // Format: "Terima Rp20.000 dari ..." atau "Uang masuk Rp20.000"
  let nominal = amountRaw;
  if (!nominal && text) {
    const match = text.match(/Rp[\s.]*([\d.,]+)/i);
    if (match) nominal = parseInt(match[1].replace(/\./g,'').replace(/,/g,''));
  }

  if (!nominal) {
    console.log('❌ Gagal parse nominal');
    return res.json({ success: false, message: 'Nominal tidak ditemukan' });
  }

  console.log(`💰 Nominal: Rp${Number(nominal).toLocaleString('id-ID')}`);

  const orderId = pending[String(nominal)];
  if (!orderId) {
    console.log(`⚠️  Tidak ada order nominal Rp${Number(nominal).toLocaleString('id-ID')}`);
    return res.json({ success: false, message: 'Order tidak ditemukan' });
  }

  console.log(`✅ Order cocok: ${orderId} → proses top up...`);
  delete pending[String(nominal)];
  await prosesTopUp(orderId);

  res.json({ success: true });
});

// ── CEK STATUS ORDER ──
app.get('/api/order/:id', (req, res) => {
  const o = orders[req.params.id];
  if (!o) return res.status(404).json({ success: false });
  res.json({ success: true, data: {
    order_id: o.order_id, status: o.status,
    product_name: o.product_name, game_id: o.game_id,
    amount: o.amount, sn: o.sn||null, message: o.message||null,
  }});
});

// ── PROSES TOP UP DIGIFLAZZ ──
async function prosesTopUp(orderId) {
  const o = orders[orderId];
  if (!o) return;
  o.status = 'processing';
  try {
    const sign = md5(C.DIGIFLAZZ_USERNAME + C.DIGIFLAZZ_API_KEY + orderId);
    const customerNo = o.server_id ? `${o.game_id}(${o.server_id})` : o.game_id;
    const r = await axios.post(`${C.DIGIFLAZZ_URL}/transaction`, {
      username: C.DIGIFLAZZ_USERNAME,
      buyer_sku_code: o.product_code,
      customer_no: customerNo,
      ref_id: orderId,
      sign,
    });
    const d = r.data.data;
    if (d.status === 'Sukses') {
      o.status = 'success'; o.sn = d.sn||'-';
      console.log(`✅ TOP UP BERHASIL: ${orderId} | SN: ${o.sn}`);
    } else {
      o.status = 'failed'; o.message = d.message||'Gagal';
      console.log(`❌ TOP UP GAGAL: ${o.message}`);
    }
  } catch (e) {
    o.status = 'failed'; o.message = e.response?.data?.data?.message||e.message;
    console.log(`❌ ERROR: ${o.message}`);
  }
}

function md5(str) { return crypto.createHash('md5').update(str).digest('hex'); }

function dummyProducts() {
  return [
    { buyer_sku_code:'mld086',  brand:'Mobile Legends', product_name:'86 Diamonds',   price:20000 },
    { buyer_sku_code:'mld172',  brand:'Mobile Legends', product_name:'172 Diamonds',  price:39000 },
    { buyer_sku_code:'mld257',  brand:'Mobile Legends', product_name:'257 Diamonds',  price:57000 },
    { buyer_sku_code:'mld514',  brand:'Mobile Legends', product_name:'514 Diamonds',  price:112000 },
    { buyer_sku_code:'mld1024', brand:'Mobile Legends', product_name:'1024 Diamonds', price:219000 },
    { buyer_sku_code:'ff100',   brand:'Free Fire',      product_name:'100 Diamond',   price:14000 },
    { buyer_sku_code:'ff310',   brand:'Free Fire',      product_name:'310 Diamond',   price:40000 },
    { buyer_sku_code:'ff520',   brand:'Free Fire',      product_name:'520 Diamond',   price:65000 },
    { buyer_sku_code:'pubg60',  brand:'PUBG Mobile',    product_name:'60 UC',         price:16000 },
    { buyer_sku_code:'pubg325', brand:'PUBG Mobile',    product_name:'325 UC',        price:78000 },
    { buyer_sku_code:'pubg660', brand:'PUBG Mobile',    product_name:'660 UC',        price:153000 },
  ];
}

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`🚀 Birazz Top Up Server jalan di port ${PORT}`));
