# Contributing

Thank you for helping. Open an issue before a large change, so that we can agree on it first.

## Run the checks

You need Node 24 and Go 1.27.

| Command | What it does | Also needs |
| --- | --- | --- |
| `npm test` | Tests of the page and the TypeScript hub | |
| `npm run typecheck` and `npm run lint` | The type check and the linter | |
| `npm run format:check` | The Prettier format check (`npm run format` applies fixes) | |
| `make -C hub test` | Tests of the Go hub | |
| `go test ./...` in `examples/kubernetes/attack-copy/fake-sites` | Tests of the fake sites that a copy talks to | |
| `make -C simulator test` | Tests of the policy simulator | Docker |

The first four run on each pull request and on `main`.

## Pull requests

- Keep each pull request to one change.
- Say what changes and why, and how you tested it.
- Add or update a test when behavior changes, and update the docs that describe it.
