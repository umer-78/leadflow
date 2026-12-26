# LeadFlow

**An AI receptionist and lead pipeline for dental clinics.** It answers patients on the clinic's website day and night, books real appointment times, spots emergencies, follows up by email, and gives the team one dashboard for all of it.

[![LeadFlow AI: the live site](.github/preview.jpg)](https://umer-78.github.io/leadflow/)

**Try it, no sign-in:** [the website and patient chat](https://umer-78.github.io/leadflow/) · [the clinic dashboard](https://umer-78.github.io/leadflow/app/) (a sample clinic with invented patients, running in your browser)

The AI runs **on your own server** with [`localbrain`](packages/localbrain), a dependency-free engine in this repo: no third-party AI service, no API keys, no model downloads, and patient messages never leave your infrastructure. If you add an Anthropic API key, a cloud model writes the answers to open questions, while emergencies, booking, prices and hours stay with the built-in engine ([how that works](DEPLOY.md#cloud-ai-answers-optional)).

| | |
| --- | --- |
| [![The overview: what came in while the clinic was closed](docs/images/app-overview.webp)](https://umer-78.github.io/leadflow/app/) | [![A week of visits in the calendar](docs/images/app-week.webp)](https://umer-78.github.io/leadflow/app/#/appointments) |
| **Overview.** What came in while you were closed, and who is waiting for a person. | **Calendar.** Drag a visit to move it, click a free time to book it. |
| [![Leads on a board by stage](docs/images/app-board.webp)](https://umer-78.github.io/leadflow/app/#/leads?view=board) | [![Searching for a treatment](docs/images/app-search.webp)](https://umer-78.github.io/leadflow/app/) |
| **Lead board.** Every lead by stage, with its score and value. | **Search.** Ctrl K finds a patient, something said in a chat, or an article. |

## What it does

- **Website chat:** one `<script>` tag adds it to any site. It handles several questions in one message, typos and follow-ups.
- **Medical safety:** fixed rules run before anything else and send emergencies to 911 or the clinic's phone. It never diagnoses and never suggests medicines.
- **Knowledge:** 71 patient articles with their sources, plus 7 policy templates a clinic fills in. Prices are quoted only if the clinic sets them.
- **Booking:** understands "next Tuesday afternoon", offers real free times and never double-books.
- **Leads:** one lead per person, scored 0 to 100 with the reason for every point.
- **Follow-up:** emails on day 0, 1, 3 and 7 that stop when the patient books, replies or opts out.
- **Reminders:** 24 hours and 2 hours before a visit, with a page to confirm, move or cancel it.
- **Calendar:** a week of visits against opening hours, and a private feed for Google Calendar, Outlook and Apple Calendar.
- **Learning:** questions it couldn't answer are listed for the team to teach.
- **Many clinics:** each clinic's data is kept apart, with Owner, Admin, Staff and Viewer roles.

Each of these is described in full in [docs/features.md](docs/features.md).

## Architecture

```
public/widget.js (~4 KB) ──► chat.html (vanilla TS) ──► POST /api/public/chat/:key
                                                          │
                     server/chat.ts — one transaction per message (row-locked conversation)
                                                          │
                     server/receptionist/engine.ts — skills pipeline on localbrain:
                       capture → safety → opt-out → medical advice → pending step
                       → intents (book, price, insurance, hours, …) → knowledge → fallback
                                                          │
        PostgreSQL (Drizzle ORM, migrations on boot) ◄────┴───► server/worker.ts (emails)
                                                          │
                     client/ — React dashboard (Vite + Tailwind)
```

- `packages/localbrain/` — the reusable AI engine (intent classifier, entity extraction, BM25 knowledge search with extractive answers, sentiment/urgency, dialogue skills). Copy it into any project; see its [README](packages/localbrain/README.md).
- `server/` — Express API, auth (scrypt + hashed session tokens), receptionist, scheduling, follow-ups, billing.
- `server/knowledge/library.ts` — the dental knowledge library every clinic receives, with sources per article; `server/knowledge/sync.ts` keeps existing clinics up to date.
- `client/chat/` — the patient chat window; `client/demo/` + `npm run build:site` — the live demo on the marketing site (`docs/`), which runs the real engine in the browser.
- `client/site/` + `npm run build:home` — the 3D clinic on the home page (three.js). `client/demo-app/` + `npm run build:app` — the dashboard demo in `docs/app/`, the real dashboard with a backend that runs in the browser.
- `client/` — dashboard and patient chat.
- `test/` — receptionist, safety, scheduling, API and page tests.

## Run it locally

Requirements: Node 20+ and PostgreSQL (Docker is the easiest way to get one).

```bash
npm install
docker compose up -d          # PostgreSQL on localhost:5432
cp .env.example .env
npm run dev                   # http://localhost:3000
```

Sign in with the demo clinic — **demo@leadflow.local / demo1234** — or create your own clinic.
Open *Settings → Website chat* to talk to the assistant, then watch the lead, booking and
emails appear in the dashboard.

## Tests

```bash
npm run lint                                   # oxlint and the type checker
npm test                                       # engine, receptionist, scheduling, quality bench
npm run eval                                   # quality report: 333 checks
TEST_DATABASE_URL=postgresql://postgres:postgres@localhost:5432/postgres npm test   # + API tests
npm run test:coverage                          # the same, and fails under 95% of lines
npm run test:pages                             # opens every page in Chrome
```

The quality bench (`test/eval/cases.ts`) holds 269 realistic patient questions and 24 conversations,
written for this test, each with the answer a good front desk would give. That makes 333 checks, and
`npm test` fails if any of them regresses. Add a case whenever you teach the assistant something new.

The API tests create a throwaway database, run the real HTTP API, and drop it afterwards.
The page tests open the website and every screen of the dashboard demo on a phone and a laptop, light and
dark. They fail on a console error, sideways scrolling, text under 12px, a button under 40px or an
accessibility fault (axe, WCAG 2.2 A and AA). CI runs all of it against PostgreSQL 16 on every push.

## Configuration

All configuration is environment variables — see [.env.example](.env.example).

| Variable | Required | Purpose |
| --- | --- | --- |
| `DATABASE_URL` | yes | PostgreSQL connection string |
| `PUBLIC_BASE_URL` | recommended | Public URL, used in email links and the widget snippet |
| `RESEND_API_KEY`, `EMAIL_FROM` | optional | Send email through [Resend](https://resend.com). Without them, emails are written and shown in the dashboard's *Emails* page but not sent |
| `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` | optional | Subscription billing |
| `SEED_DEMO` | optional | Create the demo clinic (default: on outside production) |

## Deploy

See [DEPLOY.md](DEPLOY.md) — a Render blueprint (web service + managed PostgreSQL) is included,
and the Docker image runs anywhere.

## Security

- **Every clinic is isolated**: all queries are scoped by organization, with Owner / Admin / Staff /
  Viewer roles; API routes are rate-limited (sign-in, chat and the AI self-test more tightly).
- **Pages are locked down in production** (`server/security.ts`): a Content-Security-Policy with
  same-origin scripts and connections only, no inline scripts or plugins, HSTS over https, and the
  dashboard can never be framed. Only the chat page may be framed, because `widget.js` embeds it on
  the clinic's own website.
- **The chat shows patients plain sentences**, never a raw network or programming error, and checks
  the shape of every answer from the server before drawing it.

## Honest limits

- The built-in assistant is not a large language model: it understands intent, extracts details,
  quotes the right passage and follows the flows in `server/receptionist/engine.ts`. Unusual
  questions get an honest "I'm not sure — want the team to get back to you?" and are listed for you
  to teach. With an Anthropic API key, a cloud AI model answers those open questions instead
  (`server/cloud-ai.ts`); the built-in engine still decides what is an emergency, a booking or a price.
- Appointments are *requests* for staff to confirm. The calendar feed is one way: changes are made in LeadFlow, not in Google Calendar.
- Email only (no SMS) for follow-ups and reminders.
- No link to practice-management systems (Open Dental, Dentrix, Eaglesoft) yet: appointments live in LeadFlow.
- See [docs/competitors.md](docs/competitors.md) for how LeadFlow compares with Weave, NexHealth and
  AI receptionists, and the gaps worth closing next.

## License

[MIT](LICENSE)
