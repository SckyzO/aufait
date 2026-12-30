# aufait

One page that tells me what is waiting for me across my GitHub and Forgejo repositories: what
someone asked of me, what I am waiting for, what is new since my last visit, and which repositories
need a look. I run it myself, in one container.

The name is French: _être au fait_ means knowing where things stand.

![The overview of the demonstration: six boxes of figures, the list of what needs me, and the tickets opened and closed each week](docs/overview.png)

## Where it stands

**aufait does not read any forge yet.** Connecting GitHub and Forgejo is the next version. Until
then, a real instance starts, asks for a password, keeps its settings, and says that it has no
source. The demonstration shows the rest, on made-up repositories.

What works today:

- the overview: what needs me, news, what to nudge, failing CI, pull requests from bots, open
  tickets, the flow of each week, a map of the repositories and the age of the backlog. Failing CI
  opens the repositories it counts. The other five boxes open their tickets or pull requests;
- the inbox: four lists, with snooze, "mark as seen" and undo;
- settings, themes, French and English, on a desktop or a phone;
- sign-in with a password, or through an authenticating reverse proxy.

What does not exist yet: reading GitHub or Forgejo, adding a source, choosing the repositories to
follow, alerts, and a published image. aufait will only ever read from the forges, never write.

## Try it

Docker, git and bash are enough. From a copy of this repository:

```bash
./devctl image && docker run --rm -e DEMO=1 -p 127.0.0.1:8080:8080 aufait:local
```

Then open <http://localhost:8080>. There is no password. Whoever can reach a demonstration can use
it and sees the changes of the others. Ctrl+C stops it and clears the server's data. The browser
keeps a local copy of the settings for the next page load if storage is available.

## Run it

```bash
./devctl image
docker run -d --name aufait --restart unless-stopped \
  --read-only --cap-drop ALL --security-opt no-new-privileges \
  -v aufait-data:/data -p 127.0.0.1:8080:8080 aufait:local
docker logs aufait
```

The log gives a setup code. The first page asks for it, along with the password to use from then on,
of 12 characters or more. The code changes at each start, until there is a password.

With a folder of the host instead of a volume, give it to the user of the container first:
`chown -R 1000:1000 <folder>`.

## Variables

All are optional. A variable set to nothing counts as absent, and a wrong value stops the start with
a message that says what to change.

| Variable            | Default | What it does                                                                                                                                                                              |
| ------------------- | ------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PORT`              | `8080`  | The port inside the container                                                                                                                                                             |
| `METRICS_PORT`      |         | A second port that serves `/metrics` to Prometheus: for each source, its last success, its unreadable repositories and the expiry of its token. It asks for no sign-in: do not publish it |
| `DATA_DIR`          | `/data` | Where the database is                                                                                                                                                                     |
| `LOG_LEVEL`         | `info`  | `debug`, `info`, `warn` or `error`. The setup code is written at every level                                                                                                              |
| `DEMO`              | `off`   | `1`: made-up data, no password, in-memory database. `empty`: a day with no tasks. `late`: a source that stopped answering. Refused along with the `AUTH_PROXY_` variables                 |
| `AUTH_PROXY_HEADER` |         | The header in which a proxy names the user, `Remote-User` for example. Replaces the password. Needs `AUTH_PROXY_FROM`                                                                     |
| `AUTH_PROXY_FROM`   |         | The addresses this header is accepted from: IP addresses or CIDR ranges, separated by commas                                                                                              |
| `TRUSTED_PROXIES`   |         | With a password, the addresses of the proxies that say who the client is, written the same way                                                                                            |

Language, theme and default period are in the settings of the interface.

## Behind a reverse proxy

aufait speaks plain HTTP. HTTPS, the redirection to it and HSTS belong to the proxy. Over plain HTTP
and anywhere but `localhost`, Chromium writes in its console that it ignores two security headers:
this has no effect on the page.

Two rules hold in both modes:

- **Do not publish the port of the container.** Put the proxy and aufait on the same Docker network,
  without `-p`. A connection to a published port can reach aufait with the address of the Docker
  gateway instead of its own. If that address is among those you declare, anyone who can reach the
  port passes for the proxy.
- **Declare the address of the proxy alone**, never the whole network. Whoever has a declared address
  is believed. Give the proxy a fixed address for this (`docker run --ip`, or `ipv4_address` in a
  compose file).

Send `X-Forwarded-Proto` with a single value, `https`: this is what marks the session cookie as
`Secure`. With `https, http`, as two proxies in a row may write, it is not.

### The proxy signs people in

For Authelia, Authentik and the like. aufait has no password then: a request that comes from
`AUTH_PROXY_FROM` with the header is signed in, whoever it names.

```bash
-e AUTH_PROXY_HEADER=Remote-User -e AUTH_PROXY_FROM=172.30.0.2
```

**The proxy must overwrite or remove this header when a client sends it.** aufait cannot tell a
forged header that the proxy passes on from a real one: anyone could then come in. With nginx, set it
in the same `location` as `proxy_pass`. A variable that is empty removes the header:

```nginx
auth_request /auth;
auth_request_set $user $upstream_http_remote_user;
proxy_set_header Remote-User $user;
```

To check, sign out of the proxy and send the header yourself. The answer must not contain
`"state":"open"`:

```bash
curl -H 'Remote-User: someone' https://aufait.example.org/api/session
```

If the page says that the proxy did not identify you, the log has a `proxy_refused` line with the
address the connection came from.

### aufait asks for its password

Wrong passwords are limited by address: after five, the wait goes from 30 seconds to 15 minutes.
Without `TRUSTED_PROXIES`, every client has the address of the proxy, so anyone who gets it wrong
five times keeps everybody from signing in. Sessions already open go on.

```bash
-e TRUSTED_PROXIES=172.30.0.2
```

aufait then takes the client from `X-Forwarded-For`: the entry furthest to the right that is not one
of these proxies. The proxy has to **add** the address of its client to that header, or replace the
header with it, without a port. With nginx:

```nginx
proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
proxy_set_header X-Forwarded-Proto $scheme;
```

Each failure writes a `login_failed` line with the address, which Fail2ban can read. **Make sure it
never bans the proxy**: set `TRUSTED_PROXIES` first, and add the address of the proxy to `ignoreip`.

## Back up and restore

Everything is in one SQLite database, `aufait.db`, in `/data`. Stop the container before copying it:
while it runs, part of the data can be in a second file.

```bash
docker stop aufait
docker run --rm -v aufait-data:/data:ro aufait:local tar -C /data -cf - . > aufait-backup.tar
docker start aufait
```

The backup holds the hash of the password: keep it as you would the instance itself. To restore it,
into a new volume:

```bash
docker run --rm -i -v aufait-restored:/data aufait:local tar -C /data -xf - < aufait-backup.tar
```

## Forgotten or stolen password

There is no page to change the password: the setup is done again. This closes every session, on every
device, and keeps the settings and the snoozes.

```bash
docker stop aufait
docker run --rm -v aufait-data:/data aufait:local node -e \
  "new (require('node:sqlite').DatabaseSync)('/data/aufait.db').exec('DELETE FROM auth; DELETE FROM sessions')"
docker start aufait
docker logs --tail 5 aufait
```

The log gives a new setup code. Do the setup right away: until then, the page is open to whoever has
that code.

## Contributing

[CONTRIBUTING.md](CONTRIBUTING.md) explains how the code is organised and how to work on it.

## Licence

[MIT](LICENSE)
