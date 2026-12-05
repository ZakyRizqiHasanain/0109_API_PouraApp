# Poura REST API (`0109_API_PouraApp`)

Backend REST API untuk aplikasi kasir dan inventaris kafe **Poura** menggunakan Node.js, Express.js, dan PostgreSQL.

- **Repository:** `0109_API_PouraApp`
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
│   └── 001_schema.sql              # Skema 8 tabel PostgreSQL (users, menus, raw_materials, dll.)
├── src/
│   ├── config/
│   │   └── db.js                   # Konfigurasi connection pool PostgreSQL
│   ├── controllers/
│   │   └── authController.js       # Logika register & login (BCrypt + JWT)
│   ├── middlewares/
│   │   └── authMiddleware.js       # Middleware verifyToken & requireRole
│   ├── routes/
│   │   └── authRoutes.js           # Routing /api/auth/*
│   └── app.js                      # Entry point Express & health check
├── .env.example                    # Template variabel environment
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
   Salin `.env.example` menjadi `.env`, lalu sesuaikan nilai variabelnya (`DB_PASSWORD`, `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET`).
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

## Skema Database (`sql/001_schema.sql`)
Tabel relasional PostgreSQL yang sudah dibuat:
1. `users`
2. `menus`
3. `raw_materials`
4. `menu_recipes`
5. `restocks`
6. `orders`
7. `order_items`
8. `stock_opnames`

---

## Endpoint yang Sudah Tersedia

| Method | Endpoint | Akses | Keterangan |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/health` | Publik | Cek koneksi server & database (`SELECT 1`) |
| `POST` | `/api/auth/register` | Publik | Registrasi akun (`owner` / `kasir`), hash BCrypt, simpan token, respons `201` / `409` |
| `POST` | `/api/auth/login` | Publik | Autentikasi email & password, terbitkan `access_token` & `refresh_token` |

### Contoh Request `POST /api/auth/register`
```json
{
  "name": "Zaky Rizqi",
  "email": "zaky@poura.id",
  "password": "password123",
  "role": "owner"
}
```

### Contoh Request `POST /api/auth/login`
```json
{
  "email": "zaky@poura.id",
  "password": "password123"
}
```

### Middleware Keamanan (`src/middlewares/authMiddleware.js`)
- `verifyToken`: Validasi header `Authorization: Bearer <access_token>` (`401` jika tidak valid/kedaluwarsa).
- `requireRole(...allowedRoles)`: Pembatasan hak akses berdasarkan `role` (`403` jika peran tidak diizinkan).
