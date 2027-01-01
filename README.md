# TrackFusionWeb API

[![CI](https://github.com/christianvieux/trackfusionweb-api/actions/workflows/ci-cd.yml/badge.svg)](https://github.com/christianvieux/trackfusionweb-api/actions/workflows/ci-cd.yml)

The API for **TrackFusionWeb**, a music-sharing app for uploading, discovering,
organizing, and analyzing tracks.

[Live app](https://www.trackfusionweb.com) ·
[Production API health](https://api.trackfusionweb.com/health) ·
[App repository](https://github.com/christianvieux/trackfusionweb-app)

These are the current production addresses for TrackFusionWeb. Local `.env`
changes do not change these hosted links.

## What this API does

- Creates accounts and handles secure sign-in.
- Stores track details, profiles, favorites, and privacy settings.
- Uploads and serves private audio and profile images.
- Analyzes audio for BPM and musical key.
- Sends verification and password-reset emails.

## Technology at a glance

| Technology | Role in the project |
| --- | --- |
| Node.js and Express | Runs the API and handles browser requests |
| PostgreSQL | Saves accounts, tracks, favorites, and other long-term data |
| Redis and Bull | Keeps sign-in sessions and manages background work |
| Amazon S3 / SeaweedFS | Stores private audio and images in production / locally |
| Python, librosa, and FFmpeg | Reads audio files and analyzes BPM and musical key |
| Docker, Terraform, and GitHub Actions | Supports local setup, AWS infrastructure, testing, and deployment |

## Run it locally

You can run the complete environment with Docker or run the API natively with
Nodemon. Both modes use the same `.env` format and keep local storage independent
of AWS.

### 1. Install the common requirements

- [Git](https://git-scm.com/downloads)
- Node.js 22 or newer with npm 10 or newer

Docker Desktop (or Docker Engine with Compose) is needed only for Docker mode or
when you choose to run supporting services in containers.

### 2. Download and set up the project

```bash
git clone https://github.com/christianvieux/trackfusionweb-api.git
cd trackfusionweb-api
```

If you already downloaded the project, open a terminal in its folder and skip
this step.

```bash
npm run setup
```

Setup checks Node and npm, installs the lockfile with `npm ci`, and creates `.env`
when it is missing. New files receive generated local session/JWT secrets and a
database password; their values are never printed. Existing `.env` files are
never changed. If an existing file is stale, setup lists only the setting names
that need attention.

Setup does **not** install Docker, PostgreSQL, Redis, object storage, SMTP,
Python, FFmpeg, or other system packages.

### With Docker: quickest full environment

Start the API and every supporting service in the foreground:

```bash
npm run dev:docker
```

Press `Ctrl+C` to stop the attached session. Docker prepares the database and
local storage automatically and captures development email in Mailpit.

For background mode, use the existing Compose command:

```bash
docker compose up -d --build
```

### Without Docker: native Nodemon development

Install or connect to compatible PostgreSQL, Redis, S3-compatible storage, and
SMTP services. Install Python and FFmpeg if you use audio processing. Update the
corresponding URLs and executable path in `.env`, then run:

```bash
npm run doctor
npm run db:init
npm run storage:init
npm run dev
```

`npm run dev` runs the API through Nodemon. Its preflight doctor prevents startup
when required services are unavailable or another API process already owns the
configured port.

For audio features, create a Python 3.12 virtual environment, install
`requirements.txt`, and set `PYTHON_EXECUTABLE` to its Python binary. On Windows
that is normally `venv\Scripts\python.exe`; on macOS/Linux it is normally
`venv/bin/python`. Install FFmpeg separately and make it available on `PATH`.
Each Git worktree needs its own virtual environment because `venv/` is ignored
and is not shared by Git:

```bash
python3.12 -m venv venv
venv/bin/python -m pip install -r requirements.txt
```

SMTP can point to any development inbox. To run without email delivery, set
`EMAIL_PROVIDER=disabled`, `EMAIL_DELIVERY_ENABLED=false`, and both development
token-exposure flags to `true`. Those exposure flags are rejected in production.

You can also use Docker only for supporting services while Nodemon runs on the
host:

```bash
docker compose stop api
docker compose up -d postgres redis storage storage-init mailpit
npm run doctor
npm run db:init
npm run dev
```

PostgreSQL and Redis are bound to localhost only. This support-services command
does not start the Docker API, so it does not compete with Nodemon for port 8081.

### View the API

With the default settings, open
[http://127.0.0.1:8081/health](http://127.0.0.1:8081/health). A working API
returns:

```json
{"status":"healthy"}
```

The API does not have a visual home page. Opening only the API address may show
`Cannot GET /`; that is normal. Use `/health`, connect the TrackFusionWeb App,
or request another endpoint.

## Run the container behind a gateway

The image runs as UID and GID 10001. Use `GET /health` for readiness. It returns
HTTP 200 after PostgreSQL and Redis respond and HTTP 503 when either is
unavailable. Set `API_BASE_PATH` to a single path segment such as `/app` if the
gateway retains an API prefix. The health endpoint stays at `/health`.

Configure `DATABASE_URL` and `REDIS_URL` for the service network. For a remote
production database, set `PRIVATE_DATABASE_HOST` to the exact database hostname
and include `sslmode=verify-full` in `DATABASE_URL`. Use `sslrootcert` with the path
to a trusted CA if the database uses a private CA. Production keeps the existing
database name, role, password, and port requirements. Use `rediss://` when Redis
requires TLS. Session and Bull connections use the same Redis URL. Retain Redis
persistence for pending jobs and keep its memory policy from evicting queue state.

The server can read `DATABASE_URL_FILE`, `REDIS_URL_FILE`, `SESSION_SECRET_FILE`,
`JWT_SECRET_FILE`, and `RESEND_API_KEY_FILE` if the corresponding environment
variable is unset. Apply the database schema before starting the server. The
database init and verification commands also accept `DATABASE_URL_FILE`.
For a short forwarding deadline, allow time for application work in addition to
email delivery. `EMAIL_DELIVERY_TIMEOUT_MS` can bound the Resend request between
500 and 10000 milliseconds. The default is 10000.

Supply writable scratch for media downloads and the Python cache. For a
disk-backed Linux container, set `AUDIO_ANALYSIS_SCRATCH_DIR` to a writable,
size-limited mount and point `NUMBA_CACHE_DIR` outside its reserved
`trackfusion-analysis` subdirectory. The API owns that subdirectory, creates
one workspace per attempt, and reclaims abandoned job directories on startup
while holding an exclusive `flock`. Allow space for the configured maximum
audio size, concurrent analysis jobs, and any separately mounted cache or
upload scratch. Without the setting, analysis uses the OS temporary directory.

`AUDIO_ANALYSIS_CONCURRENCY` defaults to 1. Use 0 to submit and serve status
without processing analysis. Run one analysis worker instance per hosted
queue with concurrency 1. The setting is per worker process. Separate upload,
artwork, and legacy queues can still run while analysis is active.

The analyzers compute spectral features in blocks and keep track-wide tempo,
tuning, and key statistics. `AUDIO_ANALYSIS_SAMPLE_RATE` optionally resamples
the signal used for analysis. The default is the source sample rate. Resampling
can change the reported BPM or key. Uploads and playback use the original audio.
Run `venv/bin/python python/scripts/test_analysis_features.py` to compare
blocked features with the whole-file librosa operations on generated test signals.

The container handles SIGTERM by closing
HTTP and pausing its local Bull workers, then allowing active jobs to finish
before closing the queues, Redis, and PostgreSQL. Allow 30 seconds for the
container to stop. Pending or interrupted Bull jobs need Redis state and their
staging files to recover.

Keep PostgreSQL and Redis volumes separate from the API image and scratch
directory. Local Compose persists PostgreSQL in `postgres_data` and Redis in
`redis_data`, with Redis AOF enabled. For a hosted deployment, mount persistent
storage at the dependency data directories and keep the dependencies running
independently of API activations. Keep Redis queues and sessions across API
restarts, use a no-eviction policy, and budget space and memory for AOF rewrites.
Plan PostgreSQL backups and test restores before moving database ownership.

A gateway can opt into the local queue check with `ENABLE_SHUTDOWN_CHECK=true`.
Run `/phm-hooks/check-shutdown` as the service user after closing gateway
admission. It returns 0 for empty queues, 10 for pending or active work, and
1 when it cannot check. Direct uploads go to object storage independently of
the API. Cleanup for staging objects that never reach a worker belongs in the
object store, with expiry longer than the upload URL and queue recovery window.

### Credentialed gateway routing

Set `ALLOWED_BROWSER_ORIGINS` to the exact comma-separated browser
origins permitted by the gateway. Set `FRONTEND_URL` to the App origin
used for account links.

For PHM, configure `SESSION_COOKIE_NAME=__Host-sessionId` and
`JWT_COOKIE_NAME=__Host-token`. Set `COOKIE_SECURE=true` and
`COOKIE_SAME_SITE=lax` and leave `COOKIE_DOMAIN` unset. Use the same cookie
names in the gateway allowlist. Browsers will sign in again when the API
hostname or cookie names change. Standalone uses root-level API routes and
the `sessionId` and `token` cookies by default.

For local HTTPS proxy tests with a native API bound to loopback,
`TRUST_LOOPBACK_PROXY=true` allows Express to detect HTTPS at the proxy.
Set `API_BASE_URL` to the local gateway origin and `API_BROWSER_ORIGIN` to
the allowed App origin when running `npm run registration:verify`
through that gateway.

## Local URLs and configuration

The addresses in this table assume `.env` still has its example values.

| Default local address | What it is for | Setting that changes it |
| --- | --- | --- |
| `http://127.0.0.1:8081/health` | Confirms that the API is running | `LOCAL_API_PORT` |
| `http://127.0.0.1:8081/tracks/public` | Returns public tracks as JSON | `LOCAL_API_PORT` |
| `127.0.0.1:5432` | PostgreSQL for native API development | `LOCAL_POSTGRES_PORT` and `DATABASE_URL` |
| `127.0.0.1:6379` | Redis for native API development | `LOCAL_REDIS_PORT` and `REDIS_URL` |
| `http://localhost:9000` | Serves signed local audio and image URLs | `LOCAL_STORAGE_PORT` |
| `http://127.0.0.1:8025` | Shows local verification and password-reset emails | `LOCAL_MAILPIT_UI_PORT` |

Local emails are captured by Mailpit; they are not sent to a real address.

Keep these settings aligned when either project uses a custom port or URL:

| Connection | App setting | API setting |
| --- | --- | --- |
| Browser calls the API | `NEXT_PUBLIC_API_URL` | `LOCAL_API_PORT` |
| API accepts the App | `ALLOWED_BROWSER_ORIGINS` | `ALLOWED_BROWSER_ORIGINS` |
| App displays local media | `NEXT_IMAGE_REMOTE_ORIGINS` | `LOCAL_STORAGE_PORT` |

For example, if `LOCAL_API_PORT=8181`, set
`NEXT_PUBLIC_API_URL=http://localhost:8181` in the App. If you keep the defaults,
no coordination is needed.

### Test from other devices on the LAN

The browser communicates directly with the API in development, matching the
production architecture. PostgreSQL, Redis, Mailpit, and SMTP remain
loopback-only. Local storage also remains a direct browser destination.

On a trusted private network, find the development computer's reachable LAN
address and set these API values, replacing the example address and port:

```dotenv
LOCAL_APP_PORT=3000
LOCAL_BROWSER_HOST=192.168.1.50
LOCAL_WEB_BIND_ADDRESS=0.0.0.0
ALLOWED_BROWSER_ORIGINS=http://localhost:3000,http://192.168.1.50:3000
```

For a native API, keep `STORAGE_ENDPOINT` on loopback, then set `HOST=0.0.0.0`,
`FRONTEND_URL=http://192.168.1.50:3000`, and
`STORAGE_PUBLIC_ENDPOINT=http://192.168.1.50:9000`. The App keeps
`NEXT_PUBLIC_API_URL=http://localhost:8081`; in development it substitutes the
hostname used to open the App and preserves port `8081`.

Only the App, API, and direct storage ports need LAN reachability. Restrict
ports `3000`, `8081`, and `9000` to the trusted local subnet; do not expose
PostgreSQL, Redis, Mailpit, or SMTP. WSL 2 NAT mode may require host forwarding
for those three web-facing ports.

Changing `LOCAL_WEB_BIND_ADDRESS` requires recreating the existing Compose API
and storage services before physical-device testing. Return it to `127.0.0.1`
after testing. Origin authorization alone does not expose a service to the
network.

## Common commands

Run these commands from the API folder.

| Command | What it does |
| --- | --- |
| `npm run setup` | Installs locked Node dependencies and safely prepares `.env` |
| `npm run doctor` | Checks native configuration, services, tools, and the API port without changing them |
| `npm run dev` | Checks native prerequisites and starts the API with Nodemon |
| `npm run dev:host` | Compatibility alias for `npm run dev` |
| `npm run dev:docker` | Starts the complete Docker development environment |
| `npm run db:init` | Applies the base schema and pending versioned migrations |
| `npm run feedback:review -- 25` | Prints up to 25 recent feedback reports as JSON using local owner database access |
| `docker compose up -d` | Starts the existing local setup in the background |
| `docker compose up -d --build` | Rebuilds the API and starts it; use this after code or package changes |
| `docker compose ps` | Shows which services are running and whether they are healthy |
| `docker compose logs -f api` | Shows live API messages; press `Ctrl+C` to stop viewing the messages |
| `docker compose restart api` | Restarts only the API |
| `docker compose down` | Stops the project and keeps your local data |

> **Data reset — use with care:** `docker compose down -v` stops the project
> and permanently deletes its local database, uploaded files, and captured
> emails. Most people should use `docker compose down` instead.

## Installing on retained databases

Provision a PostgreSQL database named `trackfusionweb_db` with separate login
roles for schema ownership and application access. With a local administrative
connection and protected provisioning credentials,
`scripts/provisionManagedDatabase.sql` creates these roles and the database.
Use `psql -X -v ON_ERROR_STOP=1` with the script and supply
`TRACKFUSION_SCHEMA_PASSWORD` and `TRACKFUSION_RUNTIME_PASSWORD` privately.
Run `npm run db:init -- --managed` in a separate maintenance process with
`DATABASE_URL_FILE` referring to the schema-owner connection. The initializer
locks the database and applies schema changes and runtime grants in one
transaction. Retry the same initialization after an interrupted transaction.
Use the same maintenance process for later schema changes after stopping API
consumers.

At runtime use the `trackfusionweb` login and set `REQUIRE_MANAGED_SCHEMA=true`.
The API then checks schema migrations and runtime privileges before listening.
The schema-owner connection belongs in the maintenance environment.

## Media cleanup

Track and profile changes enqueue cleanup before committing the change.
The worker checks the database references, recoverable jobs, and the
recorded object identity before sending a conditional delete. It binds the
job to the storage target where it was created. Use persistent Redis with
an AOF and `noeviction` so pending and failed jobs survive restarts. The
worker retries up to 12 times at one-hour intervals while the API runs.
Review unresolved jobs with `node scripts/reconcileMedia.js --failures`.

Each issued upload URL also schedules one staging check after 24 hours.
A job that still needs the object defers cleanup. Keep original storage
keys and leave the periodic cleanup of any legacy data to the scoped
operator workflow.

Use `node scripts/reconcileMedia.js --user 123` to review one account's
unreferenced media and `node scripts/reconcileMedia.js --user 123 --execute`
to submit confirmed candidates to the same durable worker. Dry-run is the
default. The command checks at most one page per original media folder
and queues at most 100 objects per execution. It holds candidates under
24 hours old or while media jobs may still need them. Pause new writes
while confirming candidates. The worker rechecks references and identity
after enqueueing, so a candidate report or job ID is not a deletion receipt.
Keep the report private. Verify that the storage provider enforces
conditional deletes before enabling the worker, and fence out-of-band
writes when reconciling a shared bucket. The S3-compatible rehearsal
checks the provider's behavior on a mismatched ETag.

The API has no account-deletion endpoint. After an independently authorized
account removal, the same command can review and reconcile its media.

## Troubleshooting

### The health link does not open

Open `/health` on the API address configured by `LOCAL_API_PORT`. Then check the
services and read the API messages:

```bash
docker compose ps
docker compose logs api
```

If a service shows `unhealthy` or `exited`, rebuild and start the setup again:

```bash
docker compose up -d --build
```

### Docker says a required value is missing

Make sure `.env` exists in the API folder and that `POSTGRES_PASSWORD` has a
value. Run `npm run setup` if the file is missing. Do not overwrite an existing
`.env` file unless you intend to replace your local settings.

### Native development does not start

Run `npm run doctor`. It identifies missing configuration by setting name and
checks whether PostgreSQL, Redis, S3-compatible storage, SMTP, Python, FFmpeg,
and the API port are available. It never prints credentials.

If the doctor says port 8081 is occupied, an API may already be running in
Docker. Stop only that service with `docker compose stop api`, or choose another
native `PORT`. Do not run the Docker API and native API on the same port.

### A port is already in use

The defaults are API `8081`, PostgreSQL `5432`, Redis `6379`, storage `9000`,
Mailpit inbox `8025`, and Mailpit SMTP `1025`. Change the corresponding setting
in `.env`:

```dotenv
LOCAL_API_PORT=8081
LOCAL_POSTGRES_PORT=5432
LOCAL_REDIS_PORT=6379
LOCAL_STORAGE_PORT=9000
LOCAL_MAILPIT_UI_PORT=8025
LOCAL_MAILPIT_SMTP_PORT=1025
```

Then recreate the affected containers:

```bash
docker compose up -d --force-recreate
```

When `LOCAL_API_PORT` changes, update the App's `NEXT_PUBLIC_API_URL`.
When `LOCAL_POSTGRES_PORT` or `LOCAL_REDIS_PORT` changes, update the matching
`DATABASE_URL` or `REDIS_URL` used by native development.
When `LOCAL_STORAGE_PORT` changes, update the App's
`NEXT_IMAGE_REMOTE_ORIGINS` to the exact origin, such as
`http://127.0.0.1:9100`. The API automatically signs local media URLs with
the configured storage port.

### Sign-up or password-reset emails do not arrive

This is expected locally. Open Mailpit using `LOCAL_MAILPIT_UI_PORT`. With the
default setting, its address is
[http://127.0.0.1:8025](http://127.0.0.1:8025).

### Old local data is causing errors

Compose automatically migrates an existing PostgreSQL container from the old
service role to `trackfusionweb`; it does not delete the database volume. If
`npm run doctor` reports legacy settings, update only the named `.env` entries
to match `.env.example` and keep their existing secret values.

If you are certain that you do not need any local accounts, tracks, files, or
emails, you can instead reset the local setup:

```bash
docker compose down -v
docker compose up -d --build
```

The first command permanently deletes all local project data.

If local presigned uploads return `403 Forbidden` after changing a storage
access-key name, run `npm run doctor`. When the doctor reports that storage
rejects the configured local identity, recreate only the storage services:

```bash
docker compose up -d --force-recreate storage storage-init
docker compose wait storage-init
npm run storage:verify
```

This refreshes the SeaweedFS identity and bucket configuration without deleting
the persistent storage volume.

## How the local setup fits together

```text
TrackFusionWeb App
   |
   v
TrackFusionWeb API ---- PostgreSQL   saved users, tracks, and favorites
         |\---------- Redis         sign-in sessions and background work
         |\---------- SeaweedFS     local audio and image storage
          \---------- Mailpit       local email inbox
```

Docker starts and connects these services for you. The local services use test
data only and do not require an AWS or email-provider account.

## API overview

Requests and responses use JSON unless an endpoint returns a file. Routes that
change private user data require a signed-in session.

Browser authentication is backed by the server-side session cookie. Protected
middleware also accepts the JWT cookie used by non-session clients, but a valid
browser session is sufficient on its own. This keeps `/auth/session` and
protected upload routes from disagreeing when one redundant cookie is missing.

| Area | Example routes |
| --- | --- |
| Health | `GET /health` |
| Accounts | `POST /users/register`, `GET /users/info/:userId`, `PUT /users/avatar` |
| Sign-in | `POST /auth/login`, `POST /auth/logout`, `GET /auth/session` |
| Tracks | `GET /tracks/public`, `GET /tracks/user`, `PUT /tracks/:id` |
| Favorites | `GET /tracks/favorites`, `POST /tracks/favorites` |
| Uploads | `POST /aws/presigned-url`, `POST /upload/track` |
| Audio analysis | `POST /audio/analyze`, `GET /audio/analysis-status/:jobId` |

Uploads and audio analysis run in the background. The API returns a job ID that
the App uses to check progress.

Track uploads accept audio up to 100 MiB and optional artwork up to 8 MiB.
Artwork must be at least 64 × 64 pixels and is rejected above the worker's
40-megapixel decode ceiling. The API checks trusted object metadata again before
queueing and processing; deterministic validation failures are not retried.

## Finding your way through the API

Start with [index.js](index.js) for startup and shutdown. It checks the
configuration and connects to PostgreSQL and Redis before loading
[app.js](app.js). To trace a request, find its URL prefix in `app.js`, then
open the matching file in [routes/](routes/). The order of the middleware
determines which checks run before the handler.

| If you need to change | Start here |
| --- | --- |
| Login, cookies or session rotation | [Auth controller](controllers/authController.js) and [authentication middleware](middlewares/authMiddleware.js) |
| Verification codes and registration grants | [OTP service](services/otpService.js) and [registration service](services/registrationService.js) |
| Password reset links and password changes | [Password service](services/passwordService.js) |
| Track visibility, favorites or pagination | [Individual tracks](services/trackService.js) and [track collections](services/trackCollectionService.js) |
| Upload limits or request fields | [Upload constraints](utils/uploadConstraints.js) and [track request schemas](utils/trackUploadRequest.js) |
| Job IDs, retries or upload failure messages | [Upload job policy](queue/uploadJobPolicy.js) |
| Tempo and key analysis | [Analysis worker](queue/audioAnalysisQueue.js) and [Python analysis functions](python/scripts/analysis_features.py) |

For example, a track upload crosses several files. The [signing route](routes/awsRoutes.js)
issues a URL for a temporary object. After the browser uploads it, the
[upload route](routes/uploadRoutes.js) checks ownership and size and queues
the job. The [worker](queue/uploadQueue.js) validates the downloaded bytes.
[Finalization](services/uploadFinalization.js) checks for a previous attempt
under the same owner lock used by [cleanup](services/mediaCleanup.js).
That second lookup matters if another worker saved the track during validation.

## Tests and project checks

> This section is for contributors. You do not need these commands just to run
> and view the API. Install Node.js 22 or newer before using them.

```bash
npm ci
npm test -- --runInBand
npm run smoke
docker compose exec -T api node scripts/verifyDatabase.js
```

| Command | What it checks |
| --- | --- |
| `npm ci` | Installs the exact package versions recorded by the project |
| `npm test -- --runInBand` | Runs the automated tests one at a time |
| `npm run smoke` | Makes safe requests to the API at `LOCAL_API_PORT` to confirm it responds correctly |
| `verifyDatabase.js` | Confirms that the local database has the expected structure |

JavaScript tests sit beside the modules they cover. With the Python
dependencies installed, run `venv/bin/python -m unittest discover -s python/scripts`
for the analyzer and conversion tests.

For a local end-to-end check, run `npm run registration:verify` against a
disposable development stack with Mailpit and FFmpeg available. The script
creates accounts, uploads media, and submits feedback. It also exercises
password resets, session rotation, and privacy changes. These checks share
browser cookies and run in order.

GitHub Actions also runs the test suite, dependency audit, database checks,
Docker build, and infrastructure checks on pushes and pull requests.

## Advanced configuration and deployment

> Most contributors should keep the Docker and `.env.example` defaults. This
> section is only a high-level reference for production work.

The API runs with PostgreSQL, Redis, and private media storage. To host it
independently on AWS, use the standalone Nginx and EC2 configuration in this
repository. Terraform leaves standalone compute and its Elastic IP disabled by
default. Set `enable_standalone_ec2 = true` only for an approved provisioning
plan and supply the AMI, subnet, and SSH settings for that environment. The
standalone instance also enables its CloudWatch alarms and optional email
notifications.

- Infrastructure definitions: [`infrastructure/terraform/`](infrastructure/terraform/)
- Server and Nginx configuration: [`deploy/`](deploy/)
- Local setting descriptions: [`.env.example`](.env.example)
- Blob avatar endpoint and database contract:
  [`docs/avatar-api.md`](docs/avatar-api.md)

The standalone EC2 host selects `ssm-parameter-store`. Deployments retrieve
`SESSION_SECRET`, `JWT_SECRET`, `DATABASE_URL`, and `RESEND_API_KEY` from
KMS-encrypted SSM `SecureString` parameters before generating the protected
runtime environment.

After the standalone host is provisioned, bootstrap its runtime, app, and TLS
before selecting `deploy-standalone` in a manual GitHub Actions run on `main`.
The workflow uses short-lived AWS credentials and targets the instance and
address in the reviewed Terraform plan. The HTTPS check reaches that address
using the configured API hostname. Any public DNS cutover requires a separate
review.

Production infrastructure and settings changes are restricted operator work.
Submit reviewed changes through the protected GitHub Actions workflows from
`main`; do not apply Terraform manually or deploy by editing the host. Terraform
changes must pass the workflow plan gate before an authorized apply. Non-secret
production settings belong in `deploy/ec2/production-managed.env`; secret
values belong only in the approved encrypted parameter store. Never put a
secret in a command argument, terminal transcript, log, ticket, or document.

Secret creation and rotation must use the protected operator procedure and
metadata-only verification. A `DATABASE_URL` rotation also requires a
coordinated database credential change; changing only the parameter can lock
the API out of PostgreSQL. Deployments create protected release and database
backups, run health checks, and restore the prior release and runtime
configuration after a failed health check. Restoring database contents or
private media is a separate, explicit recovery decision.

### TrackFusionWeb identity migration

The first production deployment containing the canonical naming change handles
the previous identity automatically. Before replacing anything, it creates the
normal protected release/database backup. It then migrates the Linux service
account, PostgreSQL role, `/opt` and `/etc` paths, systemd unit, runtime
configuration, and allowlisted `DATABASE_URL` parameter. The migrated API must
pass its health checks before the previous identities are retired. Any failure
during the cutover restores the backed-up release, configuration, database
ownership, Parameter Store value, and service identity.

Do not rename those resources manually before that deployment. The deployment
document deliberately recognizes the previous downloader path for this single
transition; active runtime configuration uses only `trackfusionweb` afterward.

Native development uses `npm run dev`; Docker remains optional. Native mode
requires compatible PostgreSQL, Redis, object storage, and SMTP services plus
Python 3.12 and FFmpeg for audio features. Keep `.env` aligned with
`.env.example` and use `npm run doctor` before troubleshooting application code.

## EC2 operations and troubleshooting

> These commands are for the production EC2 instance after you connect to it.
> Start with the read-only checks. Restarting services or changing production
> configuration should come only after you understand the error.

### View API status and logs

Check whether the API service is running:

```bash
sudo systemctl status trackfusionweb-api --no-pager
```

Show the 100 most recent API log lines:

```bash
sudo journalctl -u trackfusionweb-api -n 100 --no-pager
```

Show API logs from the last 30 minutes:

```bash
sudo journalctl -u trackfusionweb-api --since "30 minutes ago" --no-pager
```

Follow new API logs as they happen:

```bash
sudo journalctl -u trackfusionweb-api -f
```

Press `Ctrl+C` to stop following the logs. Logs can contain user IDs, file
names, or request details; remove sensitive information before sharing them.

### Check API health

Test the Node.js process directly on the EC2 instance:

```bash
curl -fsS http://127.0.0.1:8081/health
```

A healthy response is `{"status":"healthy"}`. Test both the direct API and the
local Nginx HTTPS path with the project's health script:

```bash
sudo bash /opt/trackfusionweb/api/deploy/ec2/check-api-health.sh 5
```

The health script prints nothing when both checks pass. A nonzero exit code or
an error message means at least one check failed. From your own computer, the
public check is
[https://api.trackfusionweb.com/health](https://api.trackfusionweb.com/health).

### Restart the API safely

Read the recent logs first. If a restart is appropriate:

```bash
sudo systemctl restart trackfusionweb-api
sudo systemctl status trackfusionweb-api --no-pager
curl -fsS http://127.0.0.1:8081/health
```

A restart briefly interrupts API requests. Do not repeatedly restart a failing
service; use the logs to find the underlying error.

### Check Nginx

If the direct health check works but the public API fails or returns `502 Bad
Gateway`, check the Nginx proxy:

```bash
sudo nginx -t
sudo systemctl status nginx --no-pager
sudo journalctl -u nginx -n 100 --no-pager
sudo tail -n 100 /var/log/nginx/error.log
```

`sudo nginx -t` must report a successful configuration test. Do not reload
Nginx after a failed test.

### Check PostgreSQL, Redis, disk, and memory

The API may be running but unable to answer requests when a required service is
down or the instance is out of resources:

```bash
sudo systemctl status postgresql redis-server --no-pager
sudo -u postgres pg_isready
redis-cli ping
df -h / /opt/trackfusionweb /var/log
free -h
```

PostgreSQL should report that it is accepting connections, and Redis should
return `PONG`.

### Validate production settings without printing secrets

The production settings file is `/etc/trackfusionweb/.env`. It contains secrets:
never print it with `cat`, load it with `source`, paste it into chat, or commit
it to Git.

Production now selects `ssm-parameter-store` in the root-owned
`/etc/trackfusionweb/secret-source`. The protected `/etc/trackfusionweb/.env` is a
generated runtime projection: do not edit its four secret values directly.
Authorized operators update production secrets through the protected Parameter
Store procedure using restricted input files and metadata-only verification.
Secret values must never appear directly in shell command arguments, terminal
transcripts, logs, tickets, or documentation.

The deployment manages `EMAIL_PROVIDER=resend` and
`EMAIL_DELIVERY_ENABLED=true`, but intentionally does not copy secrets from the
repository or GitHub Actions. It reconciles the Resend key from Parameter Store
with the other three production secrets. A production deployment fails during
preflight, before stopping the running API, if email delivery is disabled or
the key is missing.

Validate the file without displaying its values:

```bash
sudo /usr/local/bin/node --env-file=/etc/trackfusionweb/.env /opt/trackfusionweb/api/scripts/validateEnvironment.js --local-only
```

Do not edit this generated file directly. Correct the authoritative managed
setting or Parameter Store value through its approved procedure, then use the
protected GitHub Actions deployment. The workflow performs preflight validation,
installation, service restart, and health checks in the required order. Do not
deploy by editing files under `/opt/trackfusionweb/api`.

### Quick diagnosis guide

| Symptom | First checks |
| --- | --- |
| API service is inactive or repeatedly restarting | API status, recent API logs, production-settings validation |
| Direct health check fails | API logs, PostgreSQL, Redis, disk space, and memory |
| Direct health works but the public URL fails | Nginx status, Nginx error log, TLS, DNS, and AWS network rules |
| Public URL returns `502 Bad Gateway` | API service status, direct health, then Nginx logs |
| Browser reports a CORS error | Confirm the App's exact origin appears in the configured browser allowlist (`ALLOWED_BROWSER_ORIGINS`, or production's legacy `CORS_ALLOWED_ORIGINS`) |
| A deployment fails | Read the GitHub Actions deployment log; the deployment workflow attempts automatic rollback after a failed health check |

### Important production paths

| Path | Purpose |
| --- | --- |
| `/opt/trackfusionweb/api` | Current deployed API release; do not edit it directly |
| `/etc/trackfusionweb/.env` | Root-protected generated production runtime settings |
| `/etc/trackfusionweb/secret-source` | Root-protected selector; production uses `ssm-parameter-store` |
| `/etc/systemd/system/trackfusionweb-api.service` | API service definition |
| `/etc/nginx/sites-enabled/trackfusionweb-api` | Enabled Nginx site configuration |
| `/var/log/nginx/` | Nginx access and error logs |
| `/var/backups/trackfusionweb-api` | Deployment backups used for recovery |

## Security highlights

- Passwords and time-limited account tokens are stored as secure hashes.
- Sign-in cookies are HTTP-only and use stricter settings in production.
- Private media is accessed through short-lived links rather than public files.
- Production secrets are kept outside the repository.
- AWS access uses roles and short-lived credentials instead of committed keys.
