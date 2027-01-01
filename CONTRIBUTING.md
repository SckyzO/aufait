# Contributing

## Tools

Everything runs in containers: the host needs Docker, git and bash, and never runs `node`, `pnpm` or
a browser itself.

```bash
./devctl install   # the dependencies: once, then after each merge that changes them
./devctl test      # the tests; takes what vitest takes: ./devctl test tests/rules
./devctl check     # formatting, lint, types, tests and build
./devctl e2e       # builds the image people run, and tries it in a browser
./devctl run pnpm format
```

`./devctl help` lists the rest. `./devctl dev` serves the interface alone: its `/api` answers 502, for
want of a server. To see a change with data, build the image and start the demonstration:

```bash
./devctl image && docker run --rm -e DEMO=1 -p 127.0.0.1:8080:8080 aufait:local
```

`./devctl check` and `./devctl e2e` have to pass before a merge. The checks and the browser tests
run without Internet access. The image build can download dependencies, and Docker may need to
pull the images first. GitHub runs the same two commands on each pull request.

`e2e` takes what Playwright takes, which helps while working on one page:

```bash
./devctl e2e --project=desktop-en-light inbox.spec.ts
```

There are four projects: `desktop-fr-dark`, `desktop-en-light`, `phone-fr-light` and
`phone-en-dark`, all in Chromium. A fifth one, `desktop-fr-firefox`, runs only
`data-settings.spec.ts` and `search.spec.ts`. Every test also fails on a message in the console, on
an answer that refuses (`wasRefused` says which one is expected), on a request that leaves the
instance, or on a dialog of the browser.

### Dependencies

Add one with `./devctl install -D -E <package>`, and say in the pull request why it is needed.
`pnpm-workspace.yaml` refuses versions that are less than a day old, those published with less proof
of origin than before, and install scripts. If it refuses a package, choose another version. Do not
loosen these settings, and do not run `pnpm approve-builds`.

Nothing here warns of a flaw in Node itself. When Node announces one, change the version and the
digest by hand in `Dockerfile` and `config/docker/Dockerfile.dev`, and the version in `engines`, in
`package.json`. Dependabot also proposes new images, but only once a week, and a week after they
come out.

## Layers

| Folder          | Holds                                          | May import                        |
| --------------- | ---------------------------------------------- | --------------------------------- |
| `src/shared`    | The types of the domain, the API, the settings | Itself and `zod`                  |
| `src/rules`     | What is waiting for whom, and why              | `src/shared`                      |
| `src/demo`      | The made-up data                               | `src/shared`, `src/rules`         |
| `src/server`    | HTTP, sign-in, storage                         | All of the above, and Node        |
| `src/server/db` | The only place that knows about SQLite         | The same, and `node:sqlite`       |
| `src/web`       | The interface                                  | `src/shared` and browser packages |

ESLint checks most of this. Two more rules:

- `src/rules` and `src/demo` never read the clock: `now` is a parameter. The same input always gives
  the same answer, which is what makes the rules easy to test.
- The API answers with codes and numbers, never with sentences. The words are in `src/web/i18n`.

The content security policy allows no inline style and no inline script. Keep it that way: a library
that needs either has to be used differently, or not at all.

## Tests first

Write the test, see it fail for the right reason, then write the code. A bug fix comes with a test
that fails without it.

- `tests/` mirrors `src/` and runs in Vitest, in files named `*.test.ts`. The rules are tested with
  tables, one line per case, at a fixed time.
- `tests/e2e/` runs in Playwright, in files named `*.spec.ts`. A test that writes uses the instance of
  its worker (`inbox0`, `inbox1`…) and leaves it as it was.
- `tests/e2e/quality.spec.ts` checks each screen with axe. A new page, menu or dialog gets a line there.

Use made-up names everywhere: no real person, company, repository or host, in the code, the tests or
the screenshots.

## Add a language

1. Add its code to `language` in `src/shared/settings.ts`.
2. Copy the folder `src/web/i18n/en` to one named after the code, and translate its files. Each one
   has the type of its French twin: a missing text stops `./devctl check`.
3. In `src/web/i18n/index.ts`, import its files, `join` them, and add its line to `LANGUAGES`: its
   name, its locale, its dictionary, and the texts of the cosmos components if cosmos has that
   language. What is left out of those shows in English.

The language then appears in the settings and in the setup, and a browser in that language gets it by
default. A text that counts something has two forms, `one` and `other`. A language with
more, such as Polish, needs a change in `createI18n` first.

## Commits

[Conventional commits](https://www.conventionalcommits.org), in English. The subject says what
changes for someone who uses aufait; the body says why, if the subject is not enough.

```text
fix(server): check a session without writing anything

Checking a session also erased the expired ones. With a full disk or a file held
by another process, a single expired session was enough to refuse everyone. They
are now refused by their date, and erased at the next sign-in.
```

One change per commit, and no code that nothing uses yet.

## Release

`version` in `package.json` decides. In one pull request, change it, change the image that
`README.md` and `compose.yaml` name (a test compares them), and add its section to `CHANGELOG.md`,
written for someone who runs aufait. Once it is merged:

```bash
git switch main && git pull
git tag v0.3.0 && git push origin v0.3.0
```

The tag runs the checks again, then publishes the image for amd64 and arm64, then the release on
GitHub with the section of the changelog. A tag that is not the version of `package.json` stops
there. So does a version that is already published: it never changes, a fix is a new version.
