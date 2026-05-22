# ⚡ SynqDoc

**Real-time collaborative document editor — built on Next.js, Yjs CRDT, TipTap, and Socket.IO.**

---

## Table of Contents
1. [Architecture Overview](#architecture-overview)
2. [Tech Decisions](#tech-decisions)
3. [CRDT vs OT](#crdt-vs-ot)
4. [How Real-Time Sync Works](#how-real-time-sync-works)
5. [Scaling Discussion](#scaling-discussion)
6. [Quick Start](#quick-start)
7. [Environment Setup](#environment-setup)
8. [Database Setup](#database-setup)
9. [Running Locally](#running-locally)
10. [Testing the App](#testing-the-app)
11. [Deploying to Vercel](#deploying-to-vercel)

---

## Architecture Overview

```
┌──────────────────────────────────────────────────────────────────┐
│                        BROWSER CLIENTS                           │
│  ┌─────────────────────────────────────────────────────────┐    │
│  │  Next.js App (App Router)                               │    │
│  │  TipTap Editor ─── Zustand Store ─── y-ws Client       │    │
│  │                                   ─── Socket.IO Client  │    │
│  └────────────────┬────────────────────────┬───────────────┘    │
└───────────────────┼────────────────────────┼────────────────────┘
         HTTP/REST  │            WS (dual channel)│
                    ▼                            ▼
┌───────────────────────┐   ┌────────────────────────────────────┐
│  Next.js API Routes   │   │   Collaboration Server (Node.js)   │
│  /api/documents       │   │   ┌──────────────┐ ┌────────────┐  │
│  /api/comments        │   │   │ Yjs/y-ws     │ │ Socket.IO  │  │
│  /api/search          │   │   │ CRDT sync    │ │ Presence   │  │
│  /api/auth            │   │   └──────────────┘ └────────────┘  │
└──────────┬────────────┘   └────────────────────────────────────┘
           │
           ▼
┌──────────────────────────────────────────────────────────────┐
│                        DATA LAYER                            │
│   PostgreSQL (users, docs, comments)   Redis (pub/sub)       │
└──────────────────────────────────────────────────────────────┘
```

**Two WebSocket connections per client:**
- **Yjs/y-websocket** — binary CRDT diffs (the "what changed" channel)
- **Socket.IO** — presence, cursors, typing indicators (the "who's here" channel)

---

## Tech Decisions

| Choice | Why |
|---|---|
| **Next.js App Router** | Server components for shell, route-level auth guards via layouts, collocated API routes |
| **TipTap** | First-class Yjs extensions (`extension-collaboration`, `extension-collaboration-cursor`); ProseMirror schema validation |
| **Yjs** | Fastest JS CRDT (benchmarked vs Automerge). Native TipTap binding. Offline-first by design |
| **Zustand** | 3-5× less boilerplate than Redux for the store size we have. Flat slice model is sufficient |
| **PostgreSQL + Prisma** | Built-in full-text search, type-safe queries, schema migrations, Prisma Studio for inspection |
| **Socket.IO** | Auto-reconnect, rooms per document, polling fallback — presence reliability > throughput |
| **NextAuth** | Handles JWT rotation, CSRF, provider OAuth. Credentials provider lets us demo without 3rd-party auth |

---

## CRDT vs OT

### Operational Transformation (OT) — Google Docs' approach
Transforms operations relative to each other under a central server.
- ✅ Compact wire format  
- ❌ Requires a central sequencing server — true P2P is impossible  
- ❌ Algorithm is notoriously subtle for rich text  

### CRDT (Conflict-free Replicated Data Type) — Our approach
Yjs uses YATA. Every character gets a globally unique ID (clientID + logical clock). Concurrent inserts resolve deterministically — **no server coordination required**.

```
Property: merge(merge(doc, U1), U2) == merge(merge(doc, U2), U1)
The merge is commutative. Order of arrival doesn't matter.
```

- ✅ Works offline — merges on reconnect  
- ✅ No central sequencer needed  
- ✅ Mathematically proven convergence  
- ⚠️  State grows (tombstones for deleted chars) — Yjs GC handles this  
- ⚠️  Larger initial sync than OT patch history  

**We chose CRDT** because it eliminates the serialization server, enables offline editing, and Yjs's TipTap integration is production-ready.

---

## How Real-Time Sync Works

```
1. USER TYPES
   └── TipTap mutation → Y.Text update in local Yjs document

2. Yjs encodes update as compact binary diff (Uint8Array)
   └── y-websocket client sends diff to collab server

3. Collab server receives diff
   └── Broadcasts binary diff to all OTHER clients in the room

4. OTHER clients receive diff
   └── Local Yjs document merges it (CRDT: commutative, idempotent)
   └── TipTap re-renders only the changed ProseMirror nodes

5. PARALLEL: Socket.IO emits typing/cursor events
   └── Server broadcasts to room
   └── CollaborationCursor extension renders remote cursors
```

---

## Scaling Discussion

### Horizontal WS Scaling with Redis
```
             ┌──────────────────┐
             │  Redis Pub/Sub   │
             └────────┬─────────┘
          ┌───────────┴──────────┐
          ▼                      ▼
  ┌──────────────┐      ┌──────────────┐
  │  Collab #1   │      │  Collab #2   │
  └──────┬───────┘      └──────┬───────┘
  Clients A, B          Clients C, D
```
- Use `@socket.io/redis-adapter` for Socket.IO room broadcast across nodes  
- Use `y-redis` for Yjs CRDT state sync via Redis  

### DB Scaling
- Read replicas for document list queries  
- PgBouncer connection pooling (critical for Vercel/serverless)  
- Full-text search → migrate to Meilisearch at 100k+ documents  

### CDN / Edge
- Static assets → Vercel Edge Network  
- API routes → can be converted to Edge Runtime for lower latency  
- Auth JWTs are stateless → any edge node can verify  

---

## Quick Start

### Prerequisites
- Node.js 18+
- PostgreSQL 14+
- Redis 7+ (optional for local dev)

```bash
git clone <your-repo-url>
cd synqdoc
npm install --legacy-peer-deps
cp .env.example .env.local
# Fill in .env.local (see Environment Setup)
```

---

## Environment Setup

```env
# .env.local

# PostgreSQL
DATABASE_URL="postgresql://postgres:password@localhost:5432/synqdoc"

# NextAuth — generate secret: openssl rand -base64 32
NEXTAUTH_SECRET="your-super-secret-key"
NEXTAUTH_URL="http://localhost:3000"

# Redis (optional locally, required for Vercel prod)
REDIS_URL="redis://localhost:6379"

# Collaboration WebSocket server
NEXT_PUBLIC_WS_URL="http://localhost:1234"

# App
NEXT_PUBLIC_APP_URL="http://localhost:3000"
```

---

## Database Setup

### Option A: Local PostgreSQL
```bash
# macOS
brew install postgresql && brew services start postgresql
createdb synqdoc

# Ubuntu
sudo apt install postgresql
sudo -u postgres createdb synqdoc
```

### Option B: Supabase (free cloud, recommended for Vercel)
1. [supabase.com](https://supabase.com) → New project
2. Settings → Database → copy the URI (port 5432)
3. Paste into `DATABASE_URL`

### Push schema
```bash
npm run db:push       # Dev: sync schema directly
# or
npx prisma migrate dev  # Prod: create versioned migration files
```

### Inspect data
```bash
npm run db:studio     # Opens Prisma Studio at http://localhost:5555
```

---

## Running Locally

**Terminal 1 — Next.js (port 3000)**
```bash
npm run dev
```

**Terminal 2 — Collaboration server (port 1234)**
```bash
npm run dev:ws
```

**Or both at once:**
```bash
npm run dev:all
```

**Optional — Redis**
```bash
redis-server
# or Docker:
docker run -p 6379:6379 redis:alpine
```

---

## Testing the App

### 1. Register two accounts
Open **http://localhost:3000/auth/register** in two browsers (normal + incognito).

### 2. Create a document (User A)
Dashboard → **New Document** → you're taken to `/doc/<id>`

### 3. Share with User B
Top bar → **Share** → enter User B's email → Invite as Editor.
Or generate a public link and paste it in the second browser.

### 4. Test real-time sync
Both browsers on the same `/doc/<id>`.  
Type in User A's browser → changes appear instantly in User B's.  
User A's cursor shows in User B's editor with a name tag.

### 5. Test conflict resolution
Throttle one browser (Chrome DevTools → Network → Slow 3G).  
Type aggressively in both browsers.  
When throttled browser reconnects, Yjs merges both edit sets — **no data loss, no overwrites.**

### 6. Test export
Top bar → **Export** → choose:
- **TXT** → downloads plain text
- **PDF** → opens browser print dialog (save as PDF)
- **DOCX** → downloads a Word-compatible file

### 7. Test comments
Click the **comment bubble** icon → Comments panel opens.  
Add, resolve, and delete comments.

### 8. Test version history
Click the **clock** icon → Version History panel.  
Click **Save current version**, edit the doc, then **Restore this version**.

---

## Deploying to Vercel

### Step 1 — Push to GitHub
```bash
git init && git add . && git commit -m "Initial commit"
gh repo create synqdoc --public --push
```

### Step 2 — Import to Vercel
1. [vercel.com](https://vercel.com) → **New Project** → Import from GitHub → select `synqdoc`
2. Framework preset: **Next.js** (auto-detected)

### Step 3 — Set Environment Variables

In Vercel project settings → **Environment Variables**:

| Variable | Value |
|---|---|
| `DATABASE_URL` | Supabase pooled connection string (port 6543) |
| `DIRECT_URL` | Supabase direct connection string (port 5432) |
| `NEXTAUTH_SECRET` | `openssl rand -base64 32` |
| `NEXTAUTH_URL` | `https://your-app.vercel.app` |
| `NEXT_PUBLIC_WS_URL` | Your Railway/Render WS server URL |
| `NEXT_PUBLIC_APP_URL` | `https://your-app.vercel.app` |
| `REDIS_URL` | Your Upstash Redis URL |

For Supabase + Prisma, update `prisma/schema.prisma`:
```prisma
datasource db {
  provider  = "postgresql"
  url       = env("DATABASE_URL")
  directUrl = env("DIRECT_URL")
}
```

### Step 4 — Deploy the WebSocket Server

Vercel is serverless — it **cannot** run persistent WebSocket connections. Deploy `server/index.js` separately.

#### Railway (easiest)
```bash
npm install -g @railway/cli
railway login && railway init
railway up
# Set env vars in Railway dashboard: PORT=1234, NEXT_PUBLIC_APP_URL=https://your-app.vercel.app
```

#### Render
1. New Web Service → connect repo
2. Start command: `node server/index.js`
3. Set `PORT=10000`

#### Fly.io
```bash
fly launch --name synqdoc-ws && fly deploy
```

Copy the deployed WS URL → set as `NEXT_PUBLIC_WS_URL` in Vercel.

### Step 5 — Run migrations
```bash
npx prisma migrate deploy
```

### Step 6 — Deploy
```bash
vercel --prod
```
Or just push to `main` — Vercel auto-deploys.

### Step 7 — Post-deploy checklist
- [ ] `https://your-app.vercel.app` → redirects to login
- [ ] Register + login works
- [ ] Create document works
- [ ] Real-time sync works (open same doc in two browsers)
- [ ] Export works (TXT, PDF, DOCX)
- [ ] Share link works

---

## Project Structure

```
synqdoc/
├── prisma/schema.prisma          # DB schema (Users, Documents, Comments, Versions)
├── server/index.js               # WebSocket + Yjs collaboration server
├── src/
│   ├── app/
│   │   ├── api/                  # REST routes
│   │   │   ├── auth/             # NextAuth
│   │   │   ├── documents/        # CRUD, share, collaborators, versions, comments
│   │   │   ├── comments/         # Comment update/delete
│   │   │   ├── search/           # Full-text search
│   │   │   └── share/            # Public share token lookup
│   │   ├── auth/login|register/  # Auth pages
│   │   ├── dashboard/            # Document dashboard
│   │   ├── doc/[id]/             # Editor page (core)
│   │   └── share/[token]/        # Public share landing
│   ├── components/
│   │   ├── editor/               # CollaborativeEditor, Toolbar, CommentsPanel,
│   │   │                         # VersionsPanel, ShareModal, ExportMenu
│   │   ├── sidebar/              # Navigation sidebar
│   │   └── ui/                   # Button, Input, Avatar, Toaster
│   ├── hooks/                    # useCollaboration, useDocuments, useExport
│   ├── lib/                      # prisma.ts, auth.ts, utils.ts
│   ├── store/                    # Zustand appStore
│   └── types/                    # Shared TypeScript interfaces
└── .env.example
```

---

## License
MIT
