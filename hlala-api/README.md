# hlala-api — Node.js API for Hlala Link (cPanel MySQL only)

This backend is a **Node.js Express API** that connects to **cPanel MySQL**.

> ✅ Uses MySQL only (cPanel cannot run Postgres/Supabase DB directly). 
> If you need to import data from Supabase, see the “Import data” section.

---

## 1) What you should upload to cPanel
Upload the contents of this folder (or the provided `hlala-api-cpanel.zip`) into the cPanel **Setup Node.js App**:

- `server.js` (startup file)
- `routes/` (`/api/*` + storage routes)
- `middleware/` (JWT auth)
- `scripts/` (auto migration/schema on first boot)
- `schema_mysql.sql` + `migrations/`

**Do not upload**:
- `node_modules/`
- your local `.env`
- logs
- any real uploads content

---

## 2) cPanel setup (easy step-by-step)

### A. Create the database
1. Go to **cPanel → MySQL Databases**.
2. Create a database and a database user.
3. Add the user to the database with **ALL PRIVILEGES**.
4. Copy the **full prefixed names** (cPanel prefixes them). You must use the full names later.

### B. Create the Node.js app
1. In **cPanel → Setup Node.js App**, click **Create Application**.
2. **Application root**: choose a folder like `hlala-api/` **in your home directory**, not inside `public_html`.
3. **Startup file**: `server.js`
4. Mode: **Production**
5. Node version: **Node 20+**
6. Application URL: set to your API domain/subdomain with SSL, e.g. `https://api.yourdomain.com` (leave the path box empty).

### C. Upload and extract the API code
1. Upload `hlala-link-api-mysql-cpanel.zip` into the `hlala-api/` folder.
2. Click **Extract**.
3. Delete the zip afterwards.
4. If an older backend already exists (e.g. Postgres version), delete all old files first—**do not mix**.

### D. Install dependencies
- In the app panel, click **Run NPM Install**.

---

## 3) Set environment variables (VERY IMPORTANT)
In **Setup Node.js App → Environment Variables**, add these:

| Variable | Value |
|---|---|
| `MYSQL_HOST` | `localhost` |
| `MYSQL_PORT` | `3306` |
| `MYSQL_DATABASE` | **full prefixed** cPanel DB name |
| `MYSQL_USER` | **full prefixed** cPanel DB username |
| `MYSQL_PASSWORD` | MySQL user password |
| `JWT_SECRET` | Generate a new random secret (min 32 bytes) |
| `CORS_ORIGINS` | Exact frontend origin(s), comma separated, e.g. `https://example.com,https://www.example.com` |
| `UPLOAD_DIR` | `/home/<your-cpanel-user>/api-uploads` (outside `public_html`) |
| `DB_POOL_MAX` | `5` |

**Leave `PORT` unset** (Passenger/cPanel assigns it automatically).

### Generate JWT_SECRET (PowerShell example)
```powershell
node -e "console.log(require('crypto').randomBytes(48).toString('base64'))"
```

---

## 4) Start and verify
1. Start (or Restart) the app.
2. Wait 30–60 seconds for first boot.
3. Test:

**GET** `https://<api-domain>/api/health`

Expected response:
- `{"success":true,...}`

If it fails:
- Open `stderr.log` in the app root and check lines starting with `[db]` or `[boot]`.

---

## 5) Import data from Supabase (optional, one-off)
This importer is **one-time** and runs from your own computer (not from cPanel).

High level:
1. Enable **Remote MySQL** in cPanel by allowlisting your public IP.
2. Set importer environment variables in `backend/server/`.
3. Run `npm run migrate:postgres-to-mysql`.
4. Verify counts.
5. Remove your IP from Remote MySQL.

**Do not switch the frontend to the new API or delete anything until users/listings/messages/media are verified.**

---

## 6) Common gotchas
- Don’t point this API to Supabase/Postgres at runtime—this package is MySQL-only.
- Use cPanel **full prefixed** database/user names.
- `UPLOAD_DIR` must be outside `public_html`.
- `JWT_SECRET` must be at least 32 bytes.
