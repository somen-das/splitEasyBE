# SplitEasy — Group Expense Splitter PWA

Mobile-first Splitwise-style group expense splitter with automatic debt simplification and one-tap UPI settlement links.

## Monorepo Structure

```text
splitEasyPwa/
├── backend/   # Node.js + Express + MongoDB (Mongoose) REST API
└── frontend/  # Next.js (App Router, TypeScript) + Tailwind CSS PWA
```

## Quick Start

### 1. Backend (`/backend`)

```bash
cd backend
cp .env.example .env
# Edit .env with your MONGO_URI, JWT_SECRET, and FRONTEND_URL
npm install
npm run dev
```

The API runs on `http://localhost:5000` (health check: `GET /api/health`).

### 2. Frontend (`/frontend`)

```bash
cd frontend
cp .env.local.example .env.local
# Edit .env.local if your API runs on a different URL
npm install
npm run dev
```

Open `http://localhost:3000`.

### Production Build (Frontend)

```bash
cd frontend
npm run build
npm start
```

## API Overview

| Group | Method | Endpoint | Auth |
| --- | --- | --- | --- |
| Auth | POST | `/api/auth/register` | Public |
| Auth | POST | `/api/auth/login` | Public |
| Auth | GET | `/api/auth/me` | Bearer JWT |
| Auth | PUT | `/api/auth/me` | Bearer JWT |
| Groups | POST | `/api/groups` | Bearer JWT |
| Groups | GET | `/api/groups` | Bearer JWT |
| Groups | GET | `/api/groups/:id` | Bearer JWT |
| Groups | POST | `/api/groups/join/:inviteCode` | Bearer JWT |
| Groups | POST | `/api/groups/:id/close` | Bearer JWT |
| Expenses | POST | `/api/groups/:groupId/expenses` | Bearer JWT |
| Expenses | GET | `/api/groups/:groupId/expenses` | Bearer JWT |
| Expenses | DELETE | `/api/groups/:groupId/expenses/:expenseId` | Bearer JWT |
| Settlements | GET | `/api/groups/:groupId/settlements` | Bearer JWT |
| Settlements | POST | `/api/groups/:groupId/settlements/pay` | Bearer JWT |
| Settlements | DELETE | `/api/groups/:groupId/settlements/:paymentId` | Bearer JWT |
| Contact | POST | `/api/contact` | Public |
| Savings | GET | `/api/savings` | Bearer JWT |
| Savings | PUT | `/api/savings/settings` | Bearer JWT |
| Savings | POST | `/api/savings/days/:day/toggle` | Bearer JWT |
| Savings | POST | `/api/savings/import` | Bearer JWT |
| Savings | POST | `/api/savings/reset` | Bearer JWT |
| Notifications | GET | `/api/notifications` | Bearer JWT |
| Notifications | POST | `/api/notifications/read-all` | Bearer JWT |
| Notifications | PATCH | `/api/notifications/:id/read` | Bearer JWT |
| Push | GET | `/api/push/public-key` | Bearer JWT |
| Push | POST | `/api/push/subscribe` | Bearer JWT |
| Push | POST | `/api/push/unsubscribe` | Bearer JWT |
| Friends | GET | `/api/groups/past-friends` | Bearer JWT |
| Invites | GET | `/api/invites/pending` | Bearer JWT |
| Invites | GET | `/api/invites/group/:groupId` | Bearer JWT |
| Invites | POST | `/api/invites` | Bearer JWT |
| Invites | POST | `/api/invites/:inviteId/accept` | Bearer JWT |
| Invites | POST | `/api/invites/:inviteId/decline` | Bearer JWT |
