# aufait

[![CI](https://github.com/SckyzO/aufait/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/SckyzO/aufait/actions/workflows/ci.yml)
[![Version](https://img.shields.io/github/v/release/SckyzO/aufait)](CHANGELOG.md)
[![Licence](https://img.shields.io/github/license/SckyzO/aufait)](LICENSE)

One page that tells me what is waiting for me across my GitHub and Forgejo repositories: what
someone asked of me, what I am waiting for, what is new since my last visit, and which repositories
need a look. I run it myself, in one container.

The name is French: _être au fait_ means knowing where things stand.

![The overview of the demonstration: six boxes, each with a figure and a chart of what it counts, the list of what needs me, and the tickets opened and closed each week. The sidebar leads to the inbox, the repositories, the bots and the settings, and a search field stands at the top](docs/overview.png)

## Where it stands

**aufait reads GitHub. It does not read Forgejo yet.** It only ever reads: it never writes to a
forge.

It answers three questions:

- **What needs me?** An overview, and an inbox where you snooze a ticket, hide it or mark it as
  seen, with undo.
- **How are my repositories doing?** Their state and their CI, the backlog and what sleeps in it,
  and the updates opened by bots.
- **Where is that one?** <kbd>Ctrl</kbd>+<kbd>K</kbd> (<kbd>⌘</kbd>+<kbd>K</kbd> on a Mac) finds a
  repository, an issue or a pull request.

You set everything up in the browser: the sources and what to follow, spaces such as "Home" and
"Work" to look at one part at a time, the delays of the rules, the look, the alerts, the password,
and the export of it all. It speaks English and French, on a desktop or a phone, with a password of
its own or behind an authenticating reverse proxy. It has metrics for Prometheus.

![The state of the repositories in the demonstration: four boxes, then one mark per repository, grouped in the spaces "Personal" and "Work" and drawn by its state](docs/repositories.png)

![The backlog in the demonstration: the open tickets, those opened, closed and asleep over twelve weeks, a chart of each week, the growth of the backlog, and the start of the table of the repositories with the most open tickets](docs/backlog.png)

## Try it

Docker is enough:

```bash
docker run --rm -e DEMO=1 -p 127.0.0.1:8080:8080 ghcr.io/sckyzo/aufait:0.3.0
```

Then open <http://localhost:8080>. There is no password. Whoever can reach a demonstration can use
it and sees the changes of the others. Ctrl+C stops it and clears the server's data. The browser
keeps a copy of the language and of the look for the next page load, if its storage is available.
One of its made-up sources is a Forgejo, as a preview: aufait does not read Forgejo yet.

## Run it

Docker with Compose, curl and openssl are enough. In a folder of its own, get
[compose.yaml](compose.yaml), create the key that encrypts the tokens, once, then start:

```bash
curl -fLO https://raw.githubusercontent.com/SckyzO/aufait/v0.3.0/compose.yaml
mkdir -p ~/.config/aufait
openssl rand -base64 32 > ~/.config/aufait/app_secret
chmod 400 ~/.config/aufait/app_secret
sudo chown 1000 ~/.config/aufait/app_secret   # unless your user already has this number: id -u
docker compose up -d
docker compose logs
```

Create the key **before** the first start: without the file, Docker makes a folder of that name, and
aufait cannot start. To keep it elsewhere, set `AUFAIT_SECRET_FILE` to its path, outside this
folder. `AUFAIT_PORT` publishes another port than 8080.

The log gives a setup code. The first page asks for it, along with the password to use from then on,
of 12 characters or more. The code changes at each start, until there is a password.

`compose.yaml` runs aufait without root, on a read-only file system, without any capability, with at
most 512 MB of memory, with its data in the volume `aufait-data`, and publishes it on this machine
only.

With a folder of the host instead of a volume, give it to the user of the container first:
`chown -R 1000:1000 <folder>`.

To update, read the [changelog](CHANGELOG.md), [make a backup](#back-up-and-restore), change the
version of the image in `compose.yaml`, then run `docker compose up -d`. A newer version may change
the database, and an older one then refuses it. A version never changes once published.

The image is for amd64 and arm64. To check that it was built from this repository, with the `gh`
command of GitHub:

```bash
gh attestation verify oci://ghcr.io/sckyzo/aufait:0.3.0 --repo SckyzO/aufait
```

## Add a source

A source is a token and the owners it reads: your account, or an organization. In the settings,
under **Sources**, choose **Add a source**. The page links to the form of GitHub that creates the
token, filled in, and tests the token before saving it.

Create a **fine-grained** token, for the repositories you want to see, with these four repository
permissions, all read-only:

- Issues
- Pull requests
- Actions
- Commit statuses

`Contents` is not asked for, on purpose. It would let whoever holds the token read your code, and
aufait has no use for it: it shows tickets, pull requests and whether their checks pass.

- For an organization, an administrator may have to approve the token. It reads nothing until then:
  save the source anyway, it starts once the token is approved.
- GitHub does not say what a fine-grained token may do, so aufait cannot check these permissions:
  look at them on GitHub.
- A token expires. aufait warns before it does, and asks for the next one.

The first collection reads 27 weeks of history: it can take hours on many large repositories.

## Alerts

aufait cannot tell you that it has stopped. Give it, under **Alerts**, the address of a service that
expects a regular call (Healthchecks, Uptime Kuma): it calls it every five minutes while no source is
late, and that service warns you when the calls stop.

**Set up the warning once the first collection is over.** A new instance calls the address while it
has no source, then stops until its first collection has succeeded, which can take hours.

## Check the figures

`./devctl verify` compares a running instance with what the searches of GitHub find: open issues and
pull requests for each owner, reviews asked of you, and what involves you. Run it from a copy of
this repository, with git and bash. It needs the token in a file, on that machine:

```bash
export AUFAIT_VERIFY_TOKEN_FILE=/path/to/token
./devctl verify              # numbers only: safe to paste anywhere
./devctl verify --details    # also the owners and the items that differ, private ones included
./devctl verify "My source"  # when there are several sources
```

It exits with 0 if every line agrees, 1 if some differ, 2 if it could not compare. An item changed
while you measure, or since the last collection, can show as a difference. "Not followed" counts what
GitHub finds in repositories you hid or did not choose to follow.

| Variable              | What it does                                                                                          |
| --------------------- | ----------------------------------------------------------------------------------------------------- |
| `AUFAIT_CONTAINER`    | The container of the instance, `aufait` by default                                                    |
| `AUFAIT_VERIFY_FORGE` | The address of your forge when it is not github.com. The token goes to no other                       |
| `AUFAIT_DOCKER_HOST`  | The Docker that runs it, when it is another machine: `ssh://machine`. The token stays on this machine |

`--instance-network` searches from the network of the instance, for a forge that only it can reach.
It does not go with `AUFAIT_DOCKER_HOST`.

## Variables

All are optional. A variable set to nothing counts as absent, and a wrong value stops the start with
a message that says what to change.

| Variable            | Default | What it does                                                                                                                                                                              |
| ------------------- | ------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PORT`              | `8080`  | The port inside the container                                                                                                                                                             |
| `METRICS_PORT`      |         | A second port that serves `/metrics` to Prometheus: for each source, its last success, its unreadable repositories and the expiry of its token. It asks for no sign-in: do not publish it |
| `DATA_DIR`          | `/data` | Where the database is                                                                                                                                                                     |
| `APP_SECRET_FILE`   |         | A file of at least 32 random characters that encrypts the tokens. `APP_SECRET` gives them as a value. Without either, a key is created in `/data`                                         |
| `LOG_LEVEL`         | `info`  | `debug`, `info`, `warn` or `error`. The setup code is written at every level                                                                                                              |
| `DEMO`              | `off`   | `1`: made-up data, no password, in-memory database. `empty`: a day with no tasks. `late`: a source that stopped answering. Refused along with the `AUTH_PROXY_` variables                 |
| `AUTH_PROXY_HEADER` |         | The header in which a proxy names the user, `Remote-User` for example. Replaces the password. Needs `AUTH_PROXY_FROM`                                                                     |
| `AUTH_PROXY_FROM`   |         | The addresses this header is accepted from: IP addresses or CIDR ranges, separated by commas                                                                                              |
| `TRUSTED_PROXIES`   |         | With a password, the addresses of the proxies that say who the client is, written the same way                                                                                            |

Everything else is set in the Settings pages of the interface.

## Behind a reverse proxy

aufait speaks plain HTTP. HTTPS, the redirection to it and HSTS belong to the proxy. Over plain HTTP
and anywhere but `localhost`, Chromium writes in its console that it ignores two security headers:
this has no effect on the page.

Two rules hold in both modes:

- **Do not publish the port of the container.** Put the proxy and aufait on the same Docker network,
  without `-p`, or without `ports` in `compose.yaml`. A connection to a published port can reach
  aufait with the address of the Docker gateway instead of its own. If that address is among those
  you declare, anyone who can reach the port passes for the proxy.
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

Each failure writes a line with the address, which Fail2ban can read: `login_failed`, or
`password_change_failed` for a wrong current password in the settings. **Make sure it never bans the
proxy**: set `TRUSTED_PROXIES` first, and add the address of the proxy to `ignoreip`.

## Back up and restore

Everything is in one SQLite database, `aufait.db`, in `/data`. Stop the container before copying it:
while it runs, part of the data can be in a second file.

The tokens in it are encrypted. With `compose.yaml`, their key is your `app_secret` file, which is
not in `/data`: back it up too, apart from the data. Without `APP_SECRET`, the key is `aufait.key`,
in `/data`: **whoever copies `/data` then has your tokens.** Do not mount `aufait.key` on its own:
when the file does not exist, Docker makes a folder of that name. A backup restored without its key
keeps everything but the tokens: paste them again.

```bash
docker stop aufait
docker run --rm -v aufait-data:/data:ro ghcr.io/sckyzo/aufait:0.3.0 \
  tar -C /data -cf - . > aufait-backup.tar
docker start aufait
```

The backup holds the hash of the password, and maybe the key of the tokens: keep it as you would
the instance itself. To restore it, into a new volume:

```bash
docker run --rm -i -v aufait-restored:/data ghcr.io/sckyzo/aufait:0.3.0 \
  tar -C /data -xf - < aufait-backup.tar
```

To run from it with `compose.yaml`, write `name: aufait-restored` under `volumes`, in place of
`aufait-data`. Compose did not create this volume, so `docker compose down --volumes` leaves it:
remove it with `docker volume rm aufait-restored`.

**Settings > Data** also exports the settings, the spaces and your choices for the repositories to a
file. It is not a backup: it holds no token, password, heartbeat address, snooze or hidden ticket.

## Erase

**Settings > Data** erases what was collected: the repositories, the tickets, your snoozes, the
tickets you hid and the log of the collections. aufait then reads it all again, a paused source once
you resume it. It keeps the sources and their tokens, the settings, the spaces, your choices for the
repositories, hidden ones included, and the password.

To erase everything, tokens and password included, remove the container and its volume:

```bash
docker compose down --volumes
```

## Forgotten or stolen password

If you know the password, change it in Settings > Security, also when someone else may have it: this
closes every other session, on every device.

If you forgot it, the setup is done again. This closes every session, and keeps the settings and the
snoozes.

```bash
docker stop aufait
docker run --rm -v aufait-data:/data ghcr.io/sckyzo/aufait:0.3.0 node -e \
  "new (require('node:sqlite').DatabaseSync)('/data/aufait.db').exec('DELETE FROM auth; DELETE FROM sessions')"
docker start aufait
sleep 5
docker logs --tail 5 aufait
```

The log gives a new setup code. Do the setup right away: until then, the page is open to whoever has
that code.

## Contributing

[CONTRIBUTING.md](CONTRIBUTING.md) explains how the code is organised and how to work on it.

## Licence

[MIT](LICENSE)
