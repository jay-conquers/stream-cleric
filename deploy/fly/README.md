# Run the Stream Cleric bot on Fly.io

This is a headless Stream Cleric bot for one channel. One small machine stays on in Ashburn, Virginia. Nothing in this folder has been deployed. You create the Fly account and run the commands.

The machine is Fly's `shared-cpu-1x` size with 256 MB of RAM. It does not get a dedicated IPv4 address. Mods open `https://<the-app-name>.fly.dev/portal`. Stream Cleric on the desktop talks to that same address and does not start a second bot.

Expected cost, from [Fly's pricing page](https://fly.io/pricing/):

- The machine in Ashburn (`iad`) is **$2.19 per month**. Ashburn uses the 1.0 region multiplier, so the listed `shared-cpu-1x` 256 MB price is the price you pay.
- A 1 GB volume for the bot's files is extra. Fly lists volume storage at **$0.15 per GB per month**, so this volume is about **$0.15**.
- A dedicated IPv4 is **not** included and is not used. The `*.fly.dev` hostname is HTTPS already.
- After a credit card is added, Fly's free plan includes **$5 of usage every month**. This one machine plus the 1 GB volume fits inside that $5 if they are the only Fly resources. Past $5, Fly bills the overage. Do not turn auto-stop on. A stopped machine drops the Twitch chat connection.

## Guardrails: Fly is the launch substrate, not the permanent home

Fly is where hosted Stream Cleric launches. The plan of record is to move to per-user containers on multi-tenant VPS hosting once combined Cantrip Labs infrastructure spend makes it worth it (roughly $150/month, or sooner if Cantrip Companions' voice hosting has already stood up the VPS tooling). That move is only cheap if these rules hold from the first deployment:

- **The public URL is our own domain, never `*.fly.dev`.** Attach a custom domain under `streamcleric.com` to the Fly app and use that address everywhere this runbook uses the fly.dev address — `STREAMCLERIC_BOT_PUBLIC_URL`, the Twitch OAuth redirect, the portal links, and the Server URL in the desktop app. Fly is then invisible to users, mods, and Twitch: at migration only DNS moves, the URL and the registered redirect never change, and nobody has to log in again.
- **Configuration stays env-only, and state stays in the three volume files** (`bot.json`, `bot-tokens.json`, `bot-secrets.json`). Nothing Fly-specific — no Fly env vars, no Fly APIs, no fly.dev names — goes into the bot's code. The bot must keep running unchanged under the `deploy/self-host/` docker-compose stack; that stack is the portability proof. (Checked 2026-12-20: the codebase's only Fly reference outside this folder is one test fixture string.)
- **Provisioning goes through one seam.** When signup automation is built, creating a user's instance (machine, volume, secrets) happens behind a single internal function. A substrate swap then rewrites that one function instead of hunting Fly calls through the codebase.
- **Per-user isolation survives the move.** One user's bot, files, and tokens stay separate from every other user's on any substrate; the VPS design is per-user containers, not one shared bot process.

Follow the steps below with those rules in mind; where a step shows a fly.dev address, read it as the public URL.

## 1. Install flyctl

On Arch Linux:

```bash
yay -S flyctl
fly version
```

## 2. Create the Fly account

Do this in a browser. Do not put the Fly login into the repository.

```bash
fly auth signup
```

If the account already exists:

```bash
fly auth login
```

## 3. Pick an app name

Fly app names are global. `fly.toml` uses `stream-cleric`. If that name is already taken when you create the app, change `app` to `streamcleric` and use `https://streamcleric.fly.dev` everywhere below.

From the repository root (the folder that contains `packages/` and `deploy/`):

```bash
fly apps create stream-cleric --config deploy/fly/fly.toml
```

`fly launch` would also create the app, but it asks questions and can deploy. Do not use it. `fly apps create` only reserves the name.

Attach the custom domain from the Guardrails section before step 7; the fly.dev address is for testing only.

## 4. Create the volume

The volume holds `bot.json` (commands, timers, filters), `bot-tokens.json`, and `bot-secrets.json`. A redeploy keeps the volume. Deleting the volume deletes that state.

```bash
fly volume create stream_cleric_bot_data --region iad --size 1 --app stream-cleric
```

The name `stream_cleric_bot_data` matches `source` in `fly.toml`. The region must be `iad`, the same region as the machine.

## 5. Set secrets

These commands read the values from the shell. They are not written into the repo. Generate the two random values once and keep them in a password manager.

```bash
openssl rand -hex 24
openssl rand -hex 24
```

The first value is the admin token. The same string is pasted into Stream Cleric later. The second signs portal cookies. A cookie also has to match a login the process still remembers, so the secret alone cannot mint a session. Logins last 12 hours and logout drops them. Logins are kept across restarts (the file on the volume stores a hash of each login, never the cookie itself), so restarting the machine does **not** sign anyone out. To drop every login at once — the answer to a leaked moderator cookie — the channel owner uses **Sign out everywhere** in the portal, or the same call with the admin token.

```bash
fly secrets set --app stream-cleric --config deploy/fly/fly.toml \
  TWITCH_CLIENT_ID="the public client id from the Twitch console" \
  STREAMCLERIC_BOT_API_KEY="the first random value" \
  STREAMCLERIC_BOT_SESSION_SECRET="the second random value" \
  STREAMCLERIC_BOT_PUBLIC_URL="https://stream-cleric.fly.dev" \
  STREAMCLERIC_BOT_CHANNEL="yourchannel"
```

There is no Twitch client secret. The portal login is a public PKCE client. Do not set a client secret. Use the `STREAMCLERIC_BOT_*` names.

`STREAMCLERIC_BOT_BROADCASTER_ID` is optional. The bot learns it from chat. Set it only if you already know the numeric id.

Do not put the bot's Twitch access token or refresh token in `fly secrets`. Those land on the volume in step 8.

`fly secrets set` restarts the app when it already has a machine. The first time, it only stores the values.

## 6. Deploy

Still in the repository root:

```bash
fly deploy --config deploy/fly/fly.toml --app stream-cleric
```

Fly builds `packages/bot/Dockerfile`. The process listens on port 4788 inside the machine. Fly's proxy terminates HTTPS and forwards to that port. `auto_stop_machines` is `off`, and `min_machines_running` is 1, so the machine is not put to sleep.

Check that it answers:

```bash
curl -fsS https://stream-cleric.fly.dev/healthz
```

The body is `{"ok":true,"service":"stream-cleric-bot"}`.

## 7. Tell Twitch about the new redirect

On the existing Stream Cleric Twitch application, add a second OAuth redirect URL. Leave `http://localhost` and `http://localhost:4788/portal/callback` in place.

```text
https://stream-cleric.fly.dev/portal/callback
```

The portal itself is:

```text
https://stream-cleric.fly.dev/portal
```

Mods log in there with Twitch. Only the broadcaster and channel mods are allowed.

## 8. Move the local bot onto the server

On Linux the local files are under `~/.config/stream-cleric/` (`XDG_CONFIG_HOME` is honored). On Windows and macOS the upload script's default is the Stream Cleric config folder (`%APPDATA%\Stream Cleric` or `~/Library/Application Support/Stream Cleric`). `--dir` still overrides that.

| File | What it is | How it moves |
|---|---|---|
| `bot.json` | Commands, timers, filters, channel | The script below |
| `bot-secrets.json` | Admin key and the StreamElements JWT | JWT only, with `--with-se`. Do not copy the local admin key. The server uses `STREAMCLERIC_BOT_API_KEY`. |
| `bot-tokens.json` | The bot account's Twitch session | Optional. Prefer a fresh login from Stream Cleric. |
| `bot-link.json` | This computer's embedded/server choice | Stays on the desktop. Do not upload it. |

Upload the public config. This does not print the admin token or the JWT. The example `--dir` is the Linux config folder. On Windows or macOS, omit `--dir` and the script uses `%APPDATA%\Stream Cleric` or `~/Library/Application Support/Stream Cleric`.

```bash
STREAMCLERIC_BOT_API_KEY="the first random value" \
  node deploy/fly/push-config.mjs \
  --url https://stream-cleric.fly.dev \
  --dir ~/.config/stream-cleric \
  --with-se
```

Drop `--with-se` if there is no StreamElements JWT.

Then connect the bot account from Stream Cleric (next step). That runs Twitch's device-code login and stores the new session on the volume. That is the bootstrap path.

To reuse the session already on this computer instead, copy the token file once and fix its permissions. This sends the refresh token over SSH. Do not paste it into chat. `node deploy/fly/push-config.mjs --with-tokens` can upload that file over the bot API instead. It refuses a plain `http://` URL, prints a warning that the refresh token will live on the server, and warns if the local file is readable by other accounts. Prefer the device login above. Do not put the token in the command line.

```bash
fly ssh console --app stream-cleric
```

On the machine:

```bash
cat > /data/bot-tokens.json
chmod 600 /data/bot-tokens.json
```

Paste the contents of `~/.config/stream-cleric/bot-tokens.json`, press Ctrl-D, then exit. A desktop copy saved by current Stream Cleric may be sealed by the system key store. The server cannot open that file, and `node deploy/fly/push-config.mjs` refuses it without printing it. Sign the bot in from Stream Cleric instead. That stores a new session on the volume as a private file. If the pasted file is still plain JSON, restart so the process reads it:

```bash
fly machines restart --app stream-cleric
```

**What protects the tokens on the volume.** The token files are plain JSON. The desktop seals its copies with the system key store; the headless bot has no key store, so it writes its copies unsealed, with owner-only permissions (0600). Anyone who can read the volume — through `fly ssh`, a Fly API token, or the Fly account itself — has live, refreshable Twitch, YouTube, and Kick tokens. What stands in front of the volume is the Fly account and Fly's storage: Fly encrypts volumes at rest, and the files are reachable only through the running machine or through the bot's own API with the admin token. Guard the Fly account accordingly (a strong password and two-factor authentication). If that account is ever compromised, sign the bot out on Twitch, YouTube, and Kick as well as changing the Fly credentials — a copied refresh token keeps working until the platform revokes it.

## 9. Point Stream Cleric at the server

Open Stream Cleric, then Settings, then Chat & Bot, then **Bot connection**.

- Mode: **Server you run**
- Server URL: `https://stream-cleric.fly.dev`
- Admin token: the same value as `STREAMCLERIC_BOT_API_KEY`

Save. Stream Cleric stops the bot on this computer and uses the Fly bot for the Bot tab. Connect the bot account from that tab if step 8 did not copy `bot-tokens.json`. In Twitch chat, `/mod` that bot account if it is not already a mod.

Download a backup from the Bot tab (**Download config**) or from the portal (**Download config**). The file has commands, timers, filters, and the chat hooks — **including each hook's secret**, because a backup that could not restore the hooks would not be a backup. It does not contain Twitch tokens or the admin token, but a hook secret is a working webhook credential: keep the downloaded file where you would keep a password, and do not share it as though it were a plain config.

```bash
curl -fsS -H "Authorization: Bearer $STREAMCLERIC_BOT_API_KEY" \
  https://stream-cleric.fly.dev/api/export \
  -o stream-cleric-bot-config.json
```

## 10. Roll back to the bot on this computer

In Settings, set **Bot connection** back to **Embedded on this computer** and save. Stream Cleric starts the local bot again and stops calling Fly.

The Fly machine keeps running until it is stopped. Stopping it does not delete the volume:

```bash
fly scale count 0 --app stream-cleric
```

Start it again later with `fly scale count 1 --app stream-cleric`.

To undo a bad deploy but keep the data, deploy the previous image. Fly lists releases with `fly releases --app stream-cleric`. The volume is not replaced by a new image.
