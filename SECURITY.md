# Security policy

## Supported versions

Security fixes go into the latest release only. aufait is below 1.0 and keeps no older line: update
to get a fix.

## Report a vulnerability

Report it privately, through GitHub:
[Report a vulnerability](https://github.com/SckyzO/aufait/security/advisories/new), in the Security
tab of the repository. Please do not open a public issue or pull request for it.

Say which version you run, what an attacker controls, and how to reproduce it if you can. Remove any
token, password or private repository name first. I will confirm the report, fix the problem in
private, then publish an advisory with the fixed version. It credits you, unless you would rather not
be named.

A vulnerability in a dependency belongs to that project. Tell me too if aufait exposes it.

## What aufait keeps

In its database, in `/data`:

- the tokens of the forges, encrypted with AES-256-GCM. The key comes from `APP_SECRET` or
  `APP_SECRET_FILE`. Without either, it is a file in `/data`: **whoever copies `/data` can then read
  the tokens**, and the log says so at each start;
- a hash of the password, and a hash of each open session;
- what it shows: the names of repositories, the titles, authors, dates and states of issues and pull
  requests. This is not encrypted, private repositories included;
- the settings, the snoozes and what was seen. The heartbeat address is one of the settings, and is
  not encrypted: with some services, whoever has that address can answer in your place.

The browser keeps a copy of the general settings and of the appearance, for the next page load. No
secret is among them.

## What it does not keep, and does not do

- It does not store the text of issues, comments or reviews, and has no use for your code.
- It never shows a token again once saved, and does not write it to its log.
- It never writes to a forge. Give it read-only tokens all the same: that is what limits the damage
  if one is stolen.
- It sends nothing to me or to anyone else. It calls the forges you add, and the heartbeat address if
  you set one.

## Limits to know

- aufait speaks plain HTTP: put it behind a reverse proxy with HTTPS before anyone reaches it from
  another machine. The [README](README.md#behind-a-reverse-proxy) says how to do it safely.
- Whoever is signed in can make the server call any `http` or `https` address, those of your internal
  network included: by adding a source, or with the heartbeat. They learn whether it answers and with
  which status, never what it says. Behind an authenticating proxy, this holds for everyone it lets
  in.
- The demonstration (`DEMO=1`) and the metrics (`METRICS_PORT`) ask for no sign-in. That is on
  purpose, and not a vulnerability.
