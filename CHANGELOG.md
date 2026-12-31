# Changelog

What changes for someone who runs aufait. Versions follow
[Semantic Versioning](https://semver.org): below 1.0, a minor version may ask you to change
something, and says so here.

## 0.2.0

This version adds to the database, and 0.1.0 does not read it afterwards. If you may want to go back,
make a backup before you update: the README says how.

- Each figure at the top of the overview now comes with a small chart of what it is made of. The
  "Display" button of the page gives the choice between charts, bars and rings.
- Archived repositories no longer show anywhere, not even their tickets that involve you: a forge
  makes them read only, so there was nothing to do about them. "Follow archived repositories", in the
  settings, brings them back.
- You can hide a ticket or a whole repository, from the snooze menu of the inbox, and undo it. A
  hidden ticket never comes back by itself: it waits in the "Hidden" list until you show it again. A
  hidden repository is found in Settings > Repositories.
- "Needs you" is now "Needs action".
- The first figures of a collection show much sooner: issues and pull requests are stored as they
  are read, those that are open first.
- A GitHub page too heavy to be served is read again, half as large, instead of failing the whole
  source for ever.

## 0.1.0

The first version. It reads GitHub, and never writes to it. Forgejo comes later.

- The overview: what needs me, what is new, what to nudge, failing CI, pull requests from bots, open
  tickets, the flow of each week, a map of the repositories and the age of the backlog.
- The inbox: four lists, with snooze, "mark as seen" and undo.
- Sources: a read-only token for each account or organization, stored encrypted, with a warning
  before it expires, and another if the address of the forge is in `http://`.
- The repositories to follow, for each owner and one by one.
- A sign that the figures are late, a heartbeat for an outside service, and metrics for Prometheus.
- Sign-in with a password, or through an authenticating reverse proxy.
- French and English, light and dark themes, on a desktop or a phone.
- A demonstration on made-up repositories, with `DEMO=1`.
- `./devctl verify`, which compares the figures of an instance with what GitHub finds.
- An image for amd64 and arm64: `ghcr.io/sckyzo/aufait`.
