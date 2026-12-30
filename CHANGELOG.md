# Changelog

What changes for someone who runs aufait. Versions follow
[Semantic Versioning](https://semver.org): below 1.0, a minor version may ask you to change
something, and says so here.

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
