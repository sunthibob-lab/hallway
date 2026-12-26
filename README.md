# Hallway

A private place for students to message, call and hang out in small communities. It runs in the browser (Safari or Chrome on a school MacBook) with nothing to install.

- **Messages:** direct messages, group chats (up to 12), replies, reactions, edit and delete, read receipts, typing, files and pictures, search, notifications
- **Calls:** one-to-one and group voice and video (up to 8), screen sharing, full screen, picture in picture, device choice, video quality that follows the connection
- **Friends:** add by username, statuses, recently active, profiles, block and report
- **Spaces:** public or private communities with text channels, voice rooms, expiring invites, roles, timeouts, bans and a moderation log
- **Safety:** no email, phone number, real name or location is asked for or stored

## Run it on your own computer

You need Node 22 or newer and PostgreSQL 14 or newer.

```bash
createdb hallway
cp .env.example .env      # set DATABASE_URL
npm install
npm run dev               # open http://localhost:5173
```

Tables are created automatically. Browsers allow the camera and microphone on `localhost`; anywhere else they require HTTPS.

## Deploy

Pick one. Both give you a normal HTTPS website.

### Option A: one server with Docker (calls included)

You need a small Linux server with a public IP address (2 GB of memory is comfortable), Docker, and a domain name.

1. Point the domain's **A record** at the server.
2. Open these ports in the server's firewall:

   | Port | For |
   | --- | --- |
   | 80, 443 TCP | the website |
   | 3478 TCP and UDP | the call relay |
   | 49160–49300 UDP | the call relay's media |

3. Copy the project to the server. In its folder, run `cp .env.example .env` and fill in `DOMAIN`, `PUBLIC_IP`, `DB_PASSWORD`, `TURN_SECRET` and `SIGNUP_CODE`. Make each secret with `openssl rand -hex 24`.
4. Start it:

   ```bash
   docker compose up -d --build
   ```

5. Open `https://your-domain`. The certificate is fetched automatically the first time, which can take a minute.
6. Sign up, then make yourself the administrator:

   ```bash
   docker compose exec app npm run cli -- make-admin your_username
   ```

**Update:** copy the new code over, then run `docker compose up -d --build` again.

**Back up:** everything, uploads included, is in the database.

```bash
docker compose exec -T db pg_dump -U hallway hallway | gzip > hallway-backup.sql.gz
```

### Option B: a hosting service and a hosted database

This works on any host that runs a long-lived Node process and supports WebSockets, such as Render, Railway or Fly. Static or serverless hosting (Vercel, Netlify, GitHub Pages) doesn't work, because live messaging needs a process that stays running.

**Render:** choose New → Blueprint and pick this repository. `render.yaml` sets up the app and a database, and Render asks you for `SIGNUP_CODE`. Add `ADMIN_USERNAME` and the `TURN_…` settings afterwards, in the service's **Environment** page.

**Anything else:**

| Setting | Value |
| --- | --- |
| Build command | `npm ci --include=dev && npm run build` |
| Start command | `npm start` |
| Health check | `/healthz` |
| `DATABASE_URL` | your database's connection string |
| `FORCE_HTTPS` | `true` |
| `SIGNUP_CODE` | a code only your students know |

**With Supabase as the database:** use the **Session pooler** connection string (port 5432) and set `DATABASE_SSL=no-verify`. Hallway uses only the database, not Supabase's login or API, so you can turn off the Data API in the project settings.

Sign up, set `ADMIN_USERNAME` to your username and restart. Don't set it before you have signed up: whoever owns that name becomes the administrator.

Run **one copy** of the app. Presence, calls and rate limits are kept in its memory, so two copies wouldn't see each other's users.

**Calls need a relay (TURN server) on many networks.** Option A includes one. For option B, use a TURN provider that gives you a fixed username and password, or run [coturn](https://github.com/coturn/coturn) yourself, and set `TURN_URLS` with either `TURN_USERNAME` and `TURN_PASSWORD`, or `TURN_SECRET`.

### Before you invite students

- [ ] Ask the school if this is allowed. If IT agrees, they can allow your domain and the ports above.
- [ ] Set `SIGNUP_CODE`, so strangers can't join.
- [ ] Agree who answers reports. They appear under **Admin** for administrators.
- [ ] Check the rules for young people's data where you live. The default minimum age is 13 and can't be set lower.
- [ ] Open **Settings → Connection check** on a school laptop, on the school network.
- [ ] Set up a regular backup.

## School networks

Hallway uses standard web technology and doesn't try to get around filters. When something is blocked, it says so:

| What the network blocks | What happens |
| --- | --- |
| Nothing | Everything works. |
| WebSockets | Messages still work over ordinary HTTPS requests, a little slower. |
| Direct connections between laptops (common) | Calls go through your relay, if you set one up. |
| Direct connections and the relay | Calls stop trying after about 20 seconds with an explanation. Messages keep working. |
| Your domain | Nothing loads. Only the school's IT staff can change that. |
| Camera or microphone, by device policy | Hallway explains it. You can still join and listen. |

## Settings

Every setting is explained in [`.env.example`](.env.example). The ones schools ask about most: `ALLOW_UPLOADS`, `ALLOW_SCREEN_SHARE`, `ALLOW_PUBLIC_SPACES`, `ALLOW_SIGNUPS`, `MIN_AGE`, and `FORCE_TURN_RELAY`, which keeps callers from ever seeing each other's IP address.

## Privacy and safety

- **Stored:** username, display name, optional picture and bio, messages, files, and reports. Passwords and recovery keys are stored only as hashes.
- **Not stored:** email, phone, birth date (checked once at sign-up), IP address, location. Hidden locations are removed from photos and videos.
- **Recovery** uses a key shown once at sign-up. If someone loses it, an administrator can issue a new one after checking who they are in person.
- **Messages aren't end-to-end encrypted.** Whoever runs the server could read the database. Calls are encrypted between browsers.
- **Direct messages are friends-only** by default. Administrators see private messages only when someone in the conversation reports them.
- **Reports** keep a copy of the message. Only administrators see who sent a report; space moderators don't.

## Tests

```bash
createdb hallway_test
npm run typecheck
npm test                  # server and video-quality rules
npm run build
npm run test:e2e          # several real browsers talking to each other
```

The browser tests need Playwright: `npm install --no-save playwright && npx playwright install chromium`. The tests **erase** the database they use; it's set by `TEST_DATABASE_URL`.

## Limits

- Calls connect every person to every other person. That's private and cheap to run, but tops out at about 8 people on a laptop. Bigger calls would need a media server.
- Notifications arrive while Hallway is open in a tab, including a background tab.
- One server process is meant for a school-sized community, not a whole country.

## Where things are

| Folder | Contents |
| --- | --- |
| `client/` | React app |
| `server/` | Express API, Socket.IO, database |
| `server/access.ts` | every permission rule, in one place |
| `server/migrations.ts` | database tables. Add changes at the end; never edit old ones. |
| `shared/types.ts` | types used by both sides |
| `tests/` | API, video-quality and browser tests |
