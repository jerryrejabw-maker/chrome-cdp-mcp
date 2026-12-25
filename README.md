# Antigravity Chrome CDP MCP Server

MCP Server berbasis **TypeScript / Node.js** (`@modelcontextprotocol/sdk`) untuk menghubungkan **Antigravity** langsung ke **Google Chrome** menggunakan **Chrome DevTools Protocol (CDP)** lewat remote debugging port (`9222`).

## Fitur Utama (20 Tool)

### 1. Manajemen Tab & Status
| Tool | Fungsi |
| :--- | :--- |
| `chrome_status` | Cek koneksi ke Chrome CDP, versi browser, dan jumlah tab |
| `chrome_list_tabs` | Daftar semua tab Chrome (`targetId`, `title`, `url`, status aktif) |
| `chrome_new_tab` | Buka tab baru (opsional langsung menuju URL) dan attach otomatis |
| `chrome_select_tab` | Pindah ke tab tertentu berdasarkan `targetId` |
| `chrome_close_tab` | Tutup tab berdasarkan `targetId` |

### 2. Navigasi & Interaksi Halaman
| Tool | Fungsi |
| :--- | :--- |
| `chrome_navigate` | Navigasi ke URL tertentu (menunggu event `load`) |
| `chrome_go_back` | Kembali ke halaman sebelumnya |
| `chrome_go_forward` | Maju ke halaman berikutnya |
| `chrome_reload` | Muat ulang halaman (mendukung `ignoreCache: true`) |
| `chrome_click` | Klik elemen via CSS selector atau koordinat `(x, y)` |
| `chrome_type` | Ketik teks ke input/textarea/contenteditable (`clear`, `pressEnter`) |
| `chrome_press_key` | Tekan tombol keyboard (`Enter`, `Escape`, `Tab`, panah, kombinasi Ctrl/Alt/Shift/Meta) |
| `chrome_scroll` | Scroll window atau elemen tertentu (`up`, `down`, `left`, `right`, `top`, `bottom`) |
| `chrome_wait_for_selector` | Tunggu hingga elemen muncul di DOM / terlihat |

### 3. Ambil Konten & Screenshot
| Tool | Fungsi |
| :--- | :--- |
| `chrome_get_content` | Ekstrak halaman dalam mode `text`, `html`, `links`, atau `interactive` (elemen interaktif + CSS selector) |
| `chrome_screenshot` | Tangkap screenshot (`png`/`jpeg`, viewport atau `fullPage`), kembali sebagai gambar MCP + opsional simpan ke file |

### 4. Debugging & Inspeksi
| Tool | Fungsi |
| :--- | :--- |
| `chrome_evaluate` | Eksekusi JavaScript (termasuk `async`/Promise) di konteks halaman aktif |
| `chrome_get_console_logs` | Baca log console (`log`, `info`, `warning`, `error`, `debug`, dan uncaught exception) |
| `chrome_get_network_requests` | Baca daftar request/response HTTP/XHR/Fetch (filter URL, status, tipe resource) |
| `chrome_get_network_response_body` | Ambil isi body respons berdasarkan `requestId` |

---

## Prasyarat di Komputer Lokal

- **Node.js** versi 20 atau lebih baru (cek dengan `node --version`).
- **Google Chrome** sudah terinstal.
- **Antigravity** (App, IDE/extension, atau CLI) di komputer lokal.

---

## Panduan Pemasangan Lokal (5 Langkah Lengkap)

### Langkah 1: Clone Repositori
Clone repositori ini ke komputer lokal Anda lalu masuk ke foldernya:

```bash
git clone https://github.com/jerryrejabw-maker/chrome-cdp-mcp.git
cd chrome-cdp-mcp
```

### Langkah 2: Install Dependensi & Build
Install dependensi lalu kompilasi proyek TypeScript:

```bash
npm install
npm run build
```

Pastikan file hasil build `dist/index.js` terbentuk, lalu catat **path absolut**-nya:
- Contoh Windows: `C:/Users/NamaAnda/chrome-cdp-mcp/dist/index.js`
- Contoh macOS/Linux: `/Users/namaanda/chrome-cdp-mcp/dist/index.js`

*(Opsional)* Untuk menjalankan pengujian end-to-end dengan Google Chrome lokal:

```bash
npm run test:e2e
```

### Langkah 3: Jalankan Google Chrome dengan Remote Debugging
Sebelum Antigravity bisa mengontrol Chrome, jalankan Chrome dengan port debugging `9222` dan profil data terpisah.

> **Catatan Chrome 136+:** Chrome versi terbaru mewajibkan flag `--user-data-dir` terpisah (bukan profil default bawaan) agar `--remote-debugging-port` aktif.

#### Windows (PowerShell)
```powershell
& "C:\Program Files\Google\Chrome\Application\chrome.exe" `
  --remote-debugging-port=9222 `
  --user-data-dir="$env:TEMP\chrome-mcp-profile"
```

#### macOS (Terminal)
```bash
/Applications/Google\ Chrome.app/Contents/MacOS/Google\ Chrome \
  --remote-debugging-port=9222 \
  --user-data-dir="$HOME/.chrome-mcp-profile"
```

#### Linux
```bash
google-chrome \
  --remote-debugging-port=9222 \
  --user-data-dir="$HOME/.chrome-mcp-profile"
```

**Verifikasi:** Buka `http://127.0.0.1:9222/json/version` di browser (atau jalankan `curl http://127.0.0.1:9222/json/version`). Jika muncul data JSON berisi versi Chrome dan `webSocketDebuggerUrl`, berarti CDP sudah aktif.

### Langkah 4: Konfigurasi di Antigravity (`mcp_config.json`)
Edit file konfigurasi global Antigravity di:
- **macOS / Linux:** `~/.gemini/config/mcp_config.json`
- **Windows:** `C:\Users\<Username>\.gemini\config\mcp_config.json`

*(Cara cepat membuka lokasinya di Antigravity App: pastikan **Settings > General > Interface Layout** berada di mode **Software Engineering**, lalu buka **Plugins > Installed > MCP Servers > Copy Config File Path**. Di Antigravity IDE, klik **... > MCP Servers**. Di Antigravity CLI, jalankan `/mcp`.)*

Tambahkan entri `"chrome-cdp"` ke dalam objek `mcpServers` (lihat juga `mcp_config.example.json`):

> **Penting:** Jika file `mcp_config.json` sudah ada dan berisi server MCP lain, **merge (gabungkan)** blok `"chrome-cdp"` ke dalam `mcpServers` yang sudah ada — jangan menimpa server MCP lain.

```json
{
  "mcpServers": {
    "chrome-cdp": {
      "command": "node",
      "args": [
        "/ABSOLUTE/PATH/TO/chrome-cdp-mcp/dist/index.js"
      ],
      "env": {
        "CHROME_HOST": "127.0.0.1",
        "CHROME_PORT": "9222"
      }
    }
  }
}
```

> **Tips Windows:** Gunakan garis miring maju `/` (misalnya `"C:/Users/NamaAnda/chrome-cdp-mcp/dist/index.js"`) atau double backslash `\\` pada path di JSON agar valid. Jika `node` tidak ditemukan oleh Antigravity, ganti `"node"` dengan path penuh ke `node.exe` (misalnya `"C:/Program Files/nodejs/node.exe"`).

#### Opsi Konfigurasi Endpoint CDP
Anda dapat mengatur alamat CDP melalui environment variable atau argumen CLI:
- `CHROME_CDP_URL` atau `--cdp-url=http://127.0.0.1:9222`
- `CHROME_HOST` atau `--host=127.0.0.1`
- `CHROME_PORT` atau `--port=9222`

### Langkah 5: Muat Ulang MCP & Uji Coba
1. Restart Antigravity (atau jalankan `/mcp` jika memakai Antigravity CLI) agar server `chrome-cdp` dimuat.
2. Pastikan status `chrome-cdp` terhubung dengan **20 tool** terdaftar.
3. Coba kirim perintah di chat Antigravity:
   > *"Cek status Chrome lewat MCP, lalu tampilkan daftar tab yang sedang terbuka."*

---

## Checklist Otomatis untuk Agen Lokal

Jika Anda adalah agen AI lokal (misalnya Antigravity lokal) yang diminta memasang repositori ini di komputer pengguna, ikuti langkah berikut secara berurutan:

1. **Cek prasyarat:**
   - Verifikasi `node --version` (harus >= 20), `npm --version`, dan `git --version`.
   - Resolusi path absolut executable `node` (`command -v node` atau `where.exe node`) untuk berjaga-jaga jika PATH Antigravity terbatas.
2. **Clone repositori:**
   - Jika belum ada di direktori kerja pilihan pengguna, jalankan:
     ```bash
     git clone https://github.com/jerryrejabw-maker/chrome-cdp-mcp.git
     ```
   - Masuk ke direktori `chrome-cdp-mcp`.
3. **Install dependensi & build:**
   - Jalankan `npm install && npm run build`.
   - Pastikan `dist/index.js` berhasil dibuat dan catat path absolutnya (pada Windows gunakan `/` atau `\\` saat menulis JSON).
   - *(Opsional)* Jalankan `npm run test:e2e` untuk memverifikasi seluruh 20 tool jika Chrome tersedia.
4. **Konfigurasi `~/.gemini/config/mcp_config.json`:**
   - Tentukan lokasi file sesuai OS (`~/.gemini/config/mcp_config.json` di macOS/Linux atau `C:\Users\<Username>\.gemini\config\mcp_config.json` di Windows).
   - Buat direktori induk dan file dengan `{ "mcpServers": {} }` jika belum ada.
   - Baca isi JSON yang ada, lalu **merge** (tambahkan/perbarui) kunci `mcpServers["chrome-cdp"]` **tanpa menghapus atau menimpa** server MCP lain:
     ```json
     "chrome-cdp": {
       "command": "<node atau path penuh ke node>",
       "args": ["<path absolut ke chrome-cdp-mcp/dist/index.js>"],
       "env": {
         "CHROME_HOST": "127.0.0.1",
         "CHROME_PORT": "9222"
       }
     }
     ```
   - Pastikan file hasil edit tetap merupakan JSON yang valid.
5. **Verifikasi Chrome CDP di port 9222:**
   - Cek apakah `http://127.0.0.1:9222/json/version` sudah merespons JSON.
   - Jika belum aktif, jalankan atau berikan perintah peluncuran Google Chrome yang sesuai OS pengguna dengan flag `--remote-debugging-port=9222` dan `--user-data-dir` terpisah (wajib untuk Chrome 136+).
6. **Selesaikan & minta reload:**
   - Laporkan path proyek, lokasi `mcp_config.json` yang diperbarui, dan status endpoint CDP port `9222`.
   - Minta pengguna me-restart Antigravity (atau jalankan `/mcp` di CLI) dan memverifikasi bahwa server `chrome-cdp` menampilkan 20 tool aktif.

---

## Struktur Proyek

```text
chrome-cdp-mcp/
├── src/
│   ├── index.ts        # Entrypoint stdio MCP server & parsing konfigurasi
│   ├── cdp-client.ts   # Klien Chrome DevTools Protocol (HTTP + WebSocket)
│   ├── tools.ts        # Registrasi 20 tool MCP
│   └── types.ts        # Definisi tipe TypeScript
├── scripts/
│   └── test-e2e.mjs    # Pengujian end-to-end dengan Chrome asli + MCP SDK Client
├── dist/               # Hasil kompilasi JavaScript (di-generate saat build, di-ignore git)
├── mcp_config.example.json
├── package.json
├── package-lock.json
└── tsconfig.json
```
