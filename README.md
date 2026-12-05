# hushaut

A small household app for two people who share a flat: expenses and who owes
what, a shopping list, fixed costs, chores and a shared calendar. It is a PWA
you put on the home screen, it runs as one container with one SQLite file, and
it has no runtime dependency.

## State

Version 0.1.0 is the skeleton. You can sign in, say who you are, and get
greeted by name. The rest is planned in steps, each usable on its own:

1. Expenses: capture, split, balance, settle up.
2. Shopping list, also without network.
3. Fixed costs and the month close.
4. Chores, disposal and Web Push.
5. Calendar with a subscription link.
6. An MCP server.

The calendar path `/cal/test.ics` already exists. It serves a fixed test file
so you can check that Google Calendar or Outlook can reach and read a feed
before there is real data in it.

## Run it on a laptop

You need Node 22.13 or newer.

```sh
npm ci
npm run web
```

Open <http://127.0.0.1:8080>. This runs with `AUTH_MODE=none`, where every
request counts as the member with the address `dev@example.com`, and keeps the
database in `.data/`. It listens on `127.0.0.1` only. The welcome form asks
for a name, a short code of two or three letters and a language. After you
save, the home page greets you.

## Configuration

Everything is an environment variable. A missing or invalid value prints
`NAME must be set` (or what is wrong) and exits with code 2.

| Name | Meaning |
| --- | --- |
| `AUTH_MODE` | `access` (default) or `none`. `none` is for a laptop only: nobody is asked who they are. |
| `PUBLIC_ORIGIN` | Required with `access`, for the same-origin check: an `http` or `https` URL, for example `https://hushaut.example.com`. |
| `CF_ACCESS_TEAM_DOMAIN`, `CF_ACCESS_AUD` | Required with `access`. The team domain and the application audience tag. |
| `ALLOWED_EMAILS` | Required with `access`. Comma separated, at least one. The app's own allow list. |
| `DATA_DIR` | Default `/data`. The database is `DATA_DIR/hushaut.db`. |
| `PORT`, `HOST` | Default 8080, and `0.0.0.0` (`127.0.0.1` with `AUTH_MODE=none`). The public server. `PORT=0` picks a free port. With `AUTH_MODE=none` any `HOST` other than `127.0.0.1`, `::1` or `localhost` is refused unless `INSECURE_NO_SIGN_IN=1` is set. |
| `INSECURE_NO_SIGN_IN` | Only `1` counts. With `AUTH_MODE=none` it allows a `HOST` that other machines can reach. Then anybody who can reach the port is signed in as the same made-up member and can read and change everything. Leave it unset. |
| `INTERNAL_PORT` | Default 8081. The internal server. `0` turns it off. |
| `DISPLAY_TIME_ZONE` | Default `Europe/Zurich`. Decides what "today" is in the test calendar. |
| `HUSHAUT_COMMIT` | Set by the image build. Shown by `/version`. |

## Two servers

The public server (`PORT`) sits behind a Cloudflare Tunnel. Every route needs
a valid Cloudflare Access token for an address on the allow list, except two:

- `GET /healthz` answers `ok` without a token, because the kubelet probes it.
- `/cal/test.ics` and everything else under `/cal/` need no sign-in.
  Calendar clients such as Google Calendar cannot sign in to Access, so a
  subscription link has to work on its own. In 0.1.0 it serves a fixed test
  file with no personal data, to `GET` and `HEAD`. Every other path under
  `/cal/` answers 404. The server matches the raw request path exactly and
  never normalises it, so `/cal/./test.ics` and `/cal/test.ics/` are 404 as
  well. A malformed request target gets 400, as it does anywhere else. The
  log notes each fetch with its method and the name the client gives itself,
  and never the path.

The internal server (`INTERNAL_PORT`) has no sign-in and no route to the
internet. It answers `/version` and `/dump` and nothing else. The example's
network policy admits the backup job and no other pod. A policy cannot keep
out the node the pod runs on: Kubernetes always admits it. With most network
plugins a pod on that node's host network counts as the node. Set
`INTERNAL_PORT=0` where nothing takes dumps.

## Deploy

The image is `ghcr.io/sapn95/hushaut`, built for amd64 and arm64 on each
release. It runs as user 1000 and is meant to run with a read-only root file
system: it writes only to `DATA_DIR` and the temporary directory. The example
manifests set that; with plain `docker run` you add `--read-only` yourself.

`deploy/kubernetes/example/` holds a complete example: a namespace with Pod
Security `restricted`, one replica with the Recreate strategy (SQLite has one
writer), a claim, a service, network policies and a backup CronJob. All values
are placeholders. Copy the directory and replace them.

Cloudflare side, in words: publish the service through a tunnel and put an
Access application in front of the hostname with a policy for the people who
live there. Add a second Access application for the path `/cal/*` (the
wildcard is part of it) with a Bypass policy, so calendar clients can fetch
it. The wildcard leaves `/cal` and `/calendar` behind the sign-in. Access
neither checks nor logs requests that match the Bypass policy, so under
`/cal/` the app is the only guard. Take the team domain and the audience tag of
the first application for the configuration. For everything else the app checks
the token again and keeps its own allow list, so a wrong Access policy alone
does not let anyone in.

## Backup and restore

The CronJob in the example asks the internal server for `/dump`. The app
writes a consistent copy with `VACUUM INTO`, streams it and deletes it. The job
checks the SQLite header and uploads the file with rclone to an S3-compatible
bucket. It does not mount the claim.

The objects are named `hushaut/hushaut-<UTC time>.db`. A bucket rule that
expires or locks objects can name that prefix.

To restore with the example manifests, download the dump you want from the
bucket. Then stop the app and wait until its pod is gone:

```sh
kubectl -n hushaut scale deployment/hushaut --replicas=0
kubectl -n hushaut wait --for=delete pod -l app.kubernetes.io/name=hushaut --timeout=120s
```

Go on only when the wait has ended without an error. After a timeout the app
still has the database open, and a file replaced under it can be damaged. Then
start a one-off pod that mounts the claim, put the dump in its place and start
the app again:

```sh
kubectl -n hushaut apply -f - <<'EOF'
apiVersion: v1
kind: Pod
metadata:
  name: hushaut-restore
spec:
  restartPolicy: Never
  automountServiceAccountToken: false
  securityContext:
    runAsNonRoot: true
    runAsUser: 1000
    runAsGroup: 1000
    fsGroup: 1000
    seccompProfile:
      type: RuntimeDefault
  containers:
    - name: restore
      image: docker.io/library/busybox:1.37
      command: ["sleep", "3600"]
      securityContext:
        allowPrivilegeEscalation: false
        capabilities:
          drop: [ALL]
      volumeMounts:
        - name: data
          mountPath: /data
  volumes:
    - name: data
      persistentVolumeClaim:
        claimName: hushaut-data
EOF
kubectl -n hushaut wait --for=condition=Ready pod/hushaut-restore
kubectl -n hushaut exec hushaut-restore -- rm -f /data/hushaut.db /data/hushaut.db-wal /data/hushaut.db-shm
kubectl -n hushaut cp hushaut-<time>.db hushaut-restore:/data/hushaut.db
kubectl -n hushaut delete pod hushaut-restore
kubectl -n hushaut scale deployment/hushaut --replicas=1
```

`busybox:1.37` stands for any small image with `sh`, `sleep` and `tar`, which
`kubectl cp` needs in the container. Pin the one you use.

Without Kubernetes, stop the app, put the file at `DATA_DIR/hushaut.db`, remove
any `hushaut.db-wal` and `hushaut.db-shm` next to it, and start the app again.

## Development

```sh
npm run gate
```

The gate runs eslint, the hygiene script and the tests with a coverage floor
(90 % lines and functions, 80 % branches). The hygiene script reads tracked
files, so `git add` a new file before you run it. The hygiene script and its
tests need `git` on the path. Without it the hygiene tests are skipped with a
message that says so, and the script itself fails. It fails on secrets,
personal data, non-reserved e-mail addresses, tracked images, lockfile URLs
outside the public registry and personal commit identities.

`AGENTS.md` has the conventions and a map of the code. Decisions are in
`docs/adr/`.

## Security model

- Cloudflare Access signs the user in. The app verifies the RS256 token itself
  with `node:crypto`: signature, issuer, audience and expiry, with keys from
  the team's certificate endpoint. An answer from that endpoint without a
  usable key, or larger than 64 KiB, is refused and the keys already held stay
  in use.
- The allow list in `ALLOWED_EMAILS` is the app's own. A valid token for an
  address that is not on it gets `403`.
- Every state-changing request must be same-origin.
- The Content-Security-Policy allows no inline script or style.
- Refusals are logged with method, path and reason. Never with a token or an
  e-mail address. Requests under `/cal/` are logged without the path, and so
  is a refused path that looks like a calendar link (`/CAL/...`,
  `/cal%2f...`).

## Privacy

There is no telemetry and no third-party request from the browser: fonts are
served from the app. The server fetches Cloudflare's public keys and nothing
else. Your data lives in one SQLite file. The example backup job copies it
every night to the bucket you name, and nothing else leaves the pod.

## Licence

MIT, see `LICENSE`. The fonts in `public/fonts/` are IBM Plex Mono and
Schibsted Grotesk under the SIL Open Font License 1.1. The licence texts are
next to them.
