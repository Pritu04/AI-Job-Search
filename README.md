# CareerMatch AI — India | Job Finder & Smart Resume Optimizer

Production-ready SaaS platform for Indian students, freshers, and experienced professionals with full **Hostinger VPS**, **Coolify**, and **Docker Compose** deployment support.

## Architecture Overview

- **Frontend (`src/`)**: React 19 + Vite + TypeScript + Tailwind CSS + Recharts analytics + Lucide icons.
- **Backend (`server.ts`, `src/server/`)**: Node.js + Express + TypeScript REST API, `scrypt` password hashing, JWT access tokens + rotated `HttpOnly` refresh cookies, RBAC (`SUPER_ADMIN`, `CANDIDATE`, `GUEST`), rate limiting, and Helmet headers.
- **Database (`prisma/schema.prisma`, `src/server/db/database.ts`)**:
  - **Production (Hostinger VPS / Coolify / Docker)**: PostgreSQL 16 via `DATABASE_URL` with normalized relational schema (`prisma/migrations/0001_init/migration.sql`).
  - **Standalone / Local Mode**: Automatically falls back to persistent Node 22 SQLite (`storage/career_match.sqlite`) if `DATABASE_URL` is not configured.
- **AI Engine (`src/server/services/aiService.ts`)**: Structured JSON AI extraction, explainable weighted matching (`40%` Skills, `20%` Experience, `15%` Role, `10%` Education, `10%` Location, `5%` Salary), factual resume optimization, cover letters, and interview prep supporting **Gemini (`GEMINI_API_KEY`)** or **OpenAI (`AI_PROVIDER=openai` + `OPENAI_API_KEY`)**.
- **Document Processing (`src/server/services/documentService.ts` + `python-services/`)**: PDF (`PyMuPDF` / `unpdf`) and DOCX (`python-docx` / `mammoth`) extraction + real downloadable `.pdf` (`pdfkit`) and `.docx` (`docx`) export.
- **Background Worker (`src/server/workers/worker.ts`)**: Redis + BullMQ scheduled India job collector (`Jobicy India`, `Remotive`, `Himalayas`, `Adzuna India`, `Jooble India`, and authorized RSS feeds).

---

## Hostinger VPS Deployment Guide (Docker Compose + Nginx + SSL)

### 1. Provision Hostinger KVM VPS
1. Choose **Ubuntu 24.04 LTS** on Hostinger VPS.
2. Point your domain (`yourdomain.in`) `A` record to your Hostinger VPS public IPv4 address.
3. SSH into your VPS and install Docker + Docker Compose:
   ```bash
   curl -fsSL https://get.docker.com | sh
   sudo usermod -aG docker $USER
   ```

### 2. Configure Production Environment
```bash
git clone <your-repo-url> careermatch-ai
cd careermatch-ai
cp .env.example .env
```
Edit `.env` and set strong production secrets:
- `POSTGRES_USER`, `POSTGRES_PASSWORD`, `POSTGRES_DB`
- `APP_URL=https://yourdomain.in`
- `JWT_SECRET` & `JWT_REFRESH_SECRET` (generate with `openssl rand -hex 32`)
- `ADMIN_BOOTSTRAP_SECRET` (optional passcode to protect first-run Super Admin claim)
- `GEMINI_API_KEY` (or set `AI_PROVIDER=openai` and `OPENAI_API_KEY`)
- Optional India Job APIs: `ADZUNA_APP_ID`, `ADZUNA_APP_KEY`, `JOOBLE_API_KEY`

### 3. Launch Full Stack with Docker Compose
```bash
docker compose up -d --build
```
Verify all 5 services (`postgres`, `redis`, `python-service`, `app`, `worker`) are healthy:
```bash
docker compose ps
curl http://127.0.0.1:3000/api/health
```

### 4. Configure SSL & Domain with Nginx + Certbot
```bash
sudo apt update && sudo apt install -y nginx certbot python3-certbot-nginx
sudo cp deploy/nginx/careermatch.conf /etc/nginx/sites-available/careermatch
sudo sed -i 's/yourdomain.in/your-actual-domain.in/g' /etc/nginx/sites-available/careermatch
sudo ln -s /etc/nginx/sites-available/careermatch /etc/nginx/sites-enabled/
sudo nginx -t && sudo systemctl reload nginx
sudo certbot --nginx -d your-actual-domain.in -d www.your-actual-domain.in
```

---

## Coolify Deployment (Alternative on Hostinger VPS)

1. Install Coolify on your Hostinger VPS (`curl -fsSL https://cdn.coollabs.io/coolify/install.sh | bash`).
2. Create a new **Docker Compose** resource pointing to this repository (`docker-compose.yml`).
3. Set environment variables (`APP_URL`, `JWT_SECRET`, `JWT_REFRESH_SECRET`, `POSTGRES_PASSWORD`, `GEMINI_API_KEY` / `OPENAI_API_KEY`) in Coolify's Environment UI.
4. Assign your custom domain in Coolify to the `app` service (port `3000`); Coolify handles Traefik SSL automatically.

---

## PostgreSQL Backup & Restore

**Backup:**
```bash
docker compose exec -T postgres pg_dump -U careermatch careermatch_db > backup_$(date +%F).sql
```
**Restore:**
```bash
cat backup_YYYY-MM-DD.sql | docker compose exec -T postgres psql -U careermatch careermatch_db
```
