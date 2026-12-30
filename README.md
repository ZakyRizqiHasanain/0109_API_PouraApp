# Poura REST API (`0109_API_PouraApp`)

Backend REST API untuk aplikasi kasir dan inventaris kafe **Poura** menggunakan Node.js, Express.js, dan PostgreSQL 18.

- **Repository API:** `0109_API_PouraApp`
- **Repository Utama (Mobile Android):** [`0109_PouraApp`](https://github.com/ZakyRizqiHasanain/0109_PouraApp)
- **Author:** Zaky Rizqi Hasanain

---

## Tech Stack
- **Runtime & Framework:** Node.js, Express.js
- **Database:** PostgreSQL 18 (`pg`)
- **Autentikasi & Keamanan:** `jsonwebtoken` (JWT Access & Refresh Token), `bcrypt`, `cors`, `dotenv`

---

## Struktur Proyek Saat Ini
```text
poura_backend/
├── sql/
│   └── 001_schema.sql                     # Skema 8 tabel PostgreSQL (RAT SRS)
├── src/
│   ├── config/
│   │   └── db.js                          # Konfigurasi connection pool PostgreSQL
│   ├── controllers/
│   │   ├── authController.js              # Register, login, refresh token, dan logout
│   │   ├── rawMaterialController.js       # CRUDS stok bahan baku & kalkulasi field dinamis
│   │   ├── menuController.js              # CRUDS katalog menu, resep, HPP & kuota porsi real-time
│   │   ├── restockController.js           # CRUDS pengadaan bahan & Weighted Moving Average
│   │   ├── orderController.js             # CRUDS transaksi kasir POS atomik & void
│   │   ├── opnameController.js            # CRUDS audit stock opname & sinkronisasi stok
│   │   └── reportController.js            # Rekapitulasi laporan laba-rugi otomatis
│   ├── middlewares/
│   │   └── authMiddleware.js              # Middleware verifyToken & requireRole (owner/kasir)
│   ├── routes/
│   │   ├── authRoutes.js                  # Routing /api/auth/*
│   │   ├── rawMaterialRoutes.js           # Routing /api/raw-materials/*
│   │   ├── menuRoutes.js                  # Routing /api/menus/*
│   │   ├── restockRoutes.js               # Routing /api/restocks/*
│   │   ├── orderRoutes.js                 # Routing /api/orders/*
│   │   ├── opnameRoutes.js                # Routing /api/stock-opnames/*
│   │   └── reportRoutes.js                # Routing /api/reports/*
│   ├── utils/
│   │   └── periodLock.js                  # Validasi penguncian periode laporan
│   └── app.js                             # Entry point Express & health check
├── .env.example                           # Template variabel environment
├── .gitignore
└── package.json
```

---

## Cara Menjalankan Proyek Secara Lokal

1. **Install dependensi:**
   ```bash
   npm install
   ```
2. **Konfigurasi environment:**
   Salin `.env.example` menjadi `.env`, lalu sesuaikan nilai `DB_PASSWORD`, `JWT_ACCESS_SECRET`, dan `JWT_REFRESH_SECRET`.
3. **Buat database & jalankan skema tabel:**
   Buat database `poura_db` di PostgreSQL, lalu jalankan:
   ```bash
   psql -U postgres -d poura_db -f ./sql/001_schema.sql
   ```
4. **Jalankan server:**
   ```bash
   npm run dev
   ```
   Server berjalan secara default pada `http://localhost:3000`.

---

## Endpoint yang Sudah Tersedia

### 1. Health Check
| Method | Endpoint | Akses | Keterangan |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/health` | Publik | Cek koneksi server dan PostgreSQL (`SELECT 1`) |

### 2. Autentikasi (`/api/auth`)
| Method | Endpoint | Akses | Keterangan |
| :--- | :--- | :--- | :--- |
| `POST` | `/api/auth/register` | Publik | Registrasi akun (`owner` / `kasir`), validasi format email, hash BCrypt, `409` jika email duplikat, mengembalikan JWT |
| `POST` | `/api/auth/login` | Publik | Verifikasi kredensial, mengembalikan `access_token` & `refresh_token` |
| `POST` | `/api/auth/refresh` | Publik | Verifikasi & rotasi `refresh_token` dengan validasi kecocokan di tabel `users` |
| `POST` | `/api/auth/logout` | Publik | Menghapus `refresh_token` sesi di tabel `users` |

### 3. Stok Bahan Baku — CRUDS (`/api/raw-materials`)
| Method | Endpoint | Akses | Keterangan |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/raw-materials` | `owner`, `kasir` | Daftar bahan baku + filter `?search=` (nama/kode/kategori/status) beserta field dinamis (`stock_status`, `total_valuation`, `used_in_menus_count`) |
| `GET` | `/api/raw-materials/:id` | `owner`, `kasir` | Detail bahan baku beserta daftar menu yang menggunakan bahan tersebut |
| `POST` | `/api/raw-materials` | `owner` | Tambah bahan baku baru (mendukung kalkulasi otomatis `unit_cost = total_purchase_price / current_stock`) |
| `PUT` | `/api/raw-materials/:id` | `owner` | Perbarui data bahan baku & batas minimum |
| `DELETE` | `/api/raw-materials/:id` | `owner` | Hapus bahan baku (`409 Conflict` jika masih terdaftar di `menu_recipes`) |

### 4. Katalog Menu & Resep HPP — CRUDS (`/api/menus`)
| Method | Endpoint | Akses | Keterangan |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/menus` | `owner`, `kasir` | Daftar katalog menu + filter `?search=` (nama/kode/kategori/status) beserta `calculated_hpp`, `profit_margin`, `available_portions`, `availability_status`, dan daftar resep |
| `GET` | `/api/menus/:id` | `owner`, `kasir` | Detail menu beserta komposisi takaran bahan resep |
| `POST` | `/api/menus` | `owner` | Tambah menu beserta daftar dinamis resep (`menu_recipes`) |
| `PUT` | `/api/menus/:id` | `owner` | Perbarui menu beserta resep dan hitung ulang HPP & kuota porsi |
| `DELETE` | `/api/menus/:id` | `owner` | Hapus menu (`409 Conflict` jika sudah tercatat di `order_items`) |

### 5. Pengadaan / Restock Bahan Baku — CRUDS (`/api/restocks`)
| Method | Endpoint | Akses | Keterangan |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/restocks` | `owner` | Daftar riwayat pengadaan + filter `?search=` (no. faktur/supplier/bahan) |
| `GET` | `/api/restocks/:id` | `owner` | Detail transaksi restock beserta saldo bahan terkini |
| `POST` | `/api/restocks` | `owner` | Catat pengadaan baru, tambah stok, & hitung *Weighted Moving Average* `unit_cost` |
| `PUT` | `/api/restocks/:id` | `owner` | Koreksi catatan restock & sesuaikan selisih stok (`409` jika stok minus) |
| `DELETE` | `/api/restocks/:id` | `owner` | Rollback stok & hapus restock (`409 Conflict` jika stok sudah terpakai transaksi) |

### 6. Transaksi Pesanan Kasir POS & Riwayat — CRUDS (`/api/orders`)
| Method | Endpoint | Akses | Keterangan |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/orders` | `owner`, `kasir` | Daftar riwayat transaksi, ringkasan metrik, & filter `?search=` |
| `GET` | `/api/orders/:id` | `owner`, `kasir` | Detail nota transaksi beserta item, HPP, dan laba kotor |
| `POST` | `/api/orders` | `owner`, `kasir` | Proses checkout atomik (`422` jika stok kurang), potong bahan, & hitung kembalian |
| `PUT` | `/api/orders/:id` | `owner`, `kasir` | Perbarui info transaksi (pelanggan, metode bayar, nominal bayar) |
| `DELETE` | `/api/orders/:id` | `owner`, `kasir` | Void transaksi & pulihkan stok bahan (`403` jika periode laporan dikunci) |

### 7. Audit Stock Opname & Laporan Laba-Rugi (`/api/stock-opnames` & `/api/reports/pnl`)
| Method | Endpoint | Akses | Keterangan |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/stock-opnames` | `owner` | Daftar audit selisih stok + filter `?search=` (kode/bahan/alasan/status `Defisit`/`Surplus`/`Sesuai`) |
| `GET` | `/api/stock-opnames/:id` | `owner` | Detail catatan audit stock opname |
| `POST` | `/api/stock-opnames` | `owner` | Catat stok fisik aktual, hitung `discrepancy_qty` & `financial_impact`, sinkronkan stok |
| `PUT` | `/api/stock-opnames/:id` | `owner` | Koreksi hasil hitung fisik atau alasan & hitung ulang selisih/laba-rugi |
| `DELETE` | `/api/stock-opnames/:id` | `owner` | Hapus catatan opname & rollback stok (`403` jika periode dikunci, `409` jika stok minus) |
| `GET` | `/api/reports/pnl` | `owner` | Rekapitulasi otomatis Omzet, Total HPP, Laba Kotor, Dampak Opname, Laba Bersih, & Valuasi Aset |
