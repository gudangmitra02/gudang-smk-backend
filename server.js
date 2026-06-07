const express = require('express');
const cors = require('cors');
const mysql = require('mysql2/promise');

const app = express();
app.use(cors());
app.use(express.json());

const dbConfig = process.env.MYSQL_URL
  ? { uri: process.env.MYSQL_URL, waitForConnections: true, connectionLimit: 10 }
  : {
      host: process.env.DB_HOST || 'localhost',
      port: parseInt(process.env.DB_PORT || '3306'),
      database: process.env.DB_NAME || 'gudang_smk',
      user: process.env.DB_USER || 'root',
      password: process.env.DB_PASSWORD || '',
      waitForConnections: true,
      connectionLimit: 10,
    };

let pool;
async function getPool() {
  if (!pool) pool = mysql.createPool(dbConfig);
  return pool;
}

// ── GET semua barang ──────────────────────────────────────────
app.get('/api/barang', async (req, res) => {
  try {
    const db = await getPool();
    const { search, kategori, status } = req.query;
    let sql = 'SELECT * FROM barang WHERE 1=1';
    const params = [];
    if (search) { sql += ' AND (kode LIKE ? OR nama LIKE ?)'; params.push(`%${search}%`, `%${search}%`); }
    if (kategori) { sql += ' AND kategori = ?'; params.push(kategori); }
    sql += ' ORDER BY kode ASC';
    const [rows] = await db.execute(sql, params);
    let result = rows.map(r => ({ ...r, status: r.stok === 0 ? 'out' : r.stok < r.min_stok ? 'low' : 'ok' }));
    if (status) result = result.filter(r => r.status === status);
    res.json({ success: true, data: result });
  } catch (err) { res.status(500).json({ success: false, message: err.message }); }
});

// ── GET statistik ─────────────────────────────────────────────
app.get('/api/stats', async (req, res) => {
  try {
    const db = await getPool();
    const [rows] = await db.execute('SELECT stok, min_stok FROM barang');
    const total = rows.length;
    const out = rows.filter(r => r.stok === 0).length;
    const low = rows.filter(r => r.stok > 0 && r.stok < r.min_stok).length;
    res.json({ success: true, data: { total, ok: total - out - low, low, out } });
  } catch (err) { res.status(500).json({ success: false, message: err.message }); }
});

// ── GET kategori ──────────────────────────────────────────────
app.get('/api/kategori', async (req, res) => {
  try {
    const db = await getPool();
    const [rows] = await db.execute('SELECT DISTINCT kategori FROM barang ORDER BY kategori');
    res.json({ success: true, data: rows.map(r => r.kategori) });
  } catch (err) { res.status(500).json({ success: false, message: err.message }); }
});

// ── POST tambah barang ────────────────────────────────────────
app.post('/api/barang', async (req, res) => {
  try {
    const db = await getPool();
    const { kode, nama, kategori, stok, min_stok, satuan, rak, keterangan } = req.body;
    if (!kode || !nama) return res.status(400).json({ success: false, message: 'Kode dan nama wajib diisi' });
    const [result] = await db.execute(
      'INSERT INTO barang (kode, nama, kategori, stok, min_stok, satuan, rak, keterangan) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      [kode, nama, kategori || 'Umum', stok || 0, min_stok || 0, satuan || 'pcs', rak || '-', keterangan || '']
    );
    const [rows] = await db.execute('SELECT * FROM barang WHERE id = ?', [result.insertId]);
    res.status(201).json({ success: true, data: rows[0] });
  } catch (err) {
    if (err.code === 'ER_DUP_ENTRY') return res.status(409).json({ success: false, message: 'Kode barang sudah digunakan' });
    res.status(500).json({ success: false, message: err.message });
  }
});

// ── PUT edit barang ───────────────────────────────────────────
app.put('/api/barang/:id', async (req, res) => {
  try {
    const db = await getPool();
    const { kode, nama, kategori, stok, min_stok, satuan, rak, keterangan } = req.body;
    await db.execute(
      'UPDATE barang SET kode=?, nama=?, kategori=?, stok=?, min_stok=?, satuan=?, rak=?, keterangan=? WHERE id=?',
      [kode, nama, kategori, stok, min_stok, satuan, rak, keterangan, req.params.id]
    );
    const [rows] = await db.execute('SELECT * FROM barang WHERE id = ?', [req.params.id]);
    res.json({ success: true, data: rows[0] });
  } catch (err) {
    if (err.code === 'ER_DUP_ENTRY') return res.status(409).json({ success: false, message: 'Kode barang sudah digunakan' });
    res.status(500).json({ success: false, message: err.message });
  }
});

// ── DELETE hapus barang ───────────────────────────────────────
app.delete('/api/barang/:id', async (req, res) => {
  try {
    const db = await getPool();
    await db.execute('DELETE FROM barang WHERE id = ?', [req.params.id]);
    res.json({ success: true });
  } catch (err) { res.status(500).json({ success: false, message: err.message }); }
});

// ── POST sesuaikan stok ───────────────────────────────────────
app.post('/api/barang/:id/stok', async (req, res) => {
  try {
    const db = await getPool();
    const { jenis, jumlah, catatan } = req.body;
    const [rows] = await db.execute('SELECT * FROM barang WHERE id = ?', [req.params.id]);
    if (!rows.length) return res.status(404).json({ success: false, message: 'Barang tidak ditemukan' });
    const item = rows[0];
    const sebelum = item.stok;
    let sesudah;
    if (jenis === 'masuk') sesudah = sebelum + jumlah;
    else if (jenis === 'keluar') sesudah = Math.max(0, sebelum - jumlah);
    else if (jenis === 'opname') sesudah = Math.max(0, jumlah);
    else return res.status(400).json({ success: false, message: 'Jenis tidak valid' });
    await db.execute('UPDATE barang SET stok = ? WHERE id = ?', [sesudah, req.params.id]);
    await db.execute(
      'INSERT INTO riwayat_stok (barang_id, jenis, jumlah_sebelum, jumlah_sesudah, selisih, catatan) VALUES (?, ?, ?, ?, ?, ?)',
      [req.params.id, jenis, sebelum, sesudah, sesudah - sebelum, catatan || '']
    );
    const [updated] = await db.execute('SELECT * FROM barang WHERE id = ?', [req.params.id]);
    res.json({ success: true, data: updated[0] });
  } catch (err) { res.status(500).json({ success: false, message: err.message }); }
});

// ── GET riwayat stok ──────────────────────────────────────────
app.get('/api/riwayat', async (req, res) => {
  try {
    const db = await getPool();
    const [rows] = await db.execute(
      `SELECT r.*, b.kode, b.nama, b.satuan
       FROM riwayat_stok r JOIN barang b ON r.barang_id = b.id
       ORDER BY r.created_at DESC LIMIT 200`
    );
    res.json({ success: true, data: rows });
  } catch (err) { res.status(500).json({ success: false, message: err.message }); }
});

// ── Health check ──────────────────────────────────────────────
app.get('/health', (req, res) => res.json({ status: 'ok', app: 'Gudang SMK Mitra Industri 02' }));

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`Server Gudang SMK Mitra Industri 02 berjalan di port ${PORT}`));
