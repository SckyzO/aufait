# Changelog

What changes for someone who runs aufait. Versions follow
[Semantic Versioning](https://semver.org): below 1.0, a minor version may ask you to change
something, and says so here.

## 0.3.0

This version changes the database, and 0.2.0 does not read it afterwards. Make a backup before you
update: the README says how. There is nothing else to do.

- Three new pages. "Repositories" shows the state and the CI of each one, and which to look at first.
  Its "Backlog" tab shows how the open tickets grew and lists those that sleep. "Bots" gathers the
  updates that bots opened. From any page, Ctrl+K (⌘K on a Mac) finds a repository, an issue or a
  pull request.
- Spaces, such as "Home" and "Work": group up to eight in Settings > Spaces, then look at one at a
  time.
- More to set: the delays of the rules, reviews asked of your team, the accounts that count as bots,
  which boxes and blocks the overview shows, and the page that opens first. Until you change them,
  the rules are those of 0.2.0.
- Settings > Security changes the password and closes your other sessions.
- Settings > Data exports and imports the settings, without any token, password or heartbeat address.
  It also erases what was collected, to read it all again, and shows the log of the collections.
- The overview now has the address `/overview`, and `/` leads to the page you chose. Old bookmarks
  still work.
- The figures at the top of the overview take a third less room.
- Fixed: what is not yours no longer shows in the inbox for a repository where only your items are
  followed. A collection that failed just after you added an owner no longer makes the next one
  announce old tickets as new.
- Fixed: removing a source while aufait waited for the quota of GitHub could hang for up to a minute.
- Fixed: a repository that you hide and show again is read again in full right away, instead of up to
  a day later. Its old figures stay in the meantime.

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
