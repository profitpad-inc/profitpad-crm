- Read `HANDOFF.md` before starting any task.
- `HANDOFF.md` is a snapshot, not a log: what the project is, its structure, where we're at, what's next. When something changes, replace the old text and delete what is done. Never add dated entries, and keep it under about 150 lines. How a feature works goes in `FEATURES.md` and `docs/`; decisions the code does not explain go in `docs/history.md`, in a sentence or two.
- `CHANGELOG.md` is for people using the CRM. When a change is noticeable to them, add one plain line under "Unreleased" in the same change: what changed, no file names, no client names. Mark anything that breaks existing setups with **Breaking:**.
- Never read `docs/history.md` whole (about 900 KB); grep it.
- Read `LOCAL.md` too if it exists. It is gitignored and holds this machine's own setup: how to reach the server and the database, and which tools to use. Never copy its values (addresses, SSH aliases, ports, local paths) into tracked files; write "see LOCAL.md" instead.
- Do not run the preview or verify changes in the browser unless the user explicitly asks.

## Database

- Before any destructive change (DROP, TRUNCATE, mass DELETE/UPDATE, migrations that alter existing data), ask the user first and take a backup (commands in `LOCAL.md`).

## Releasing and deploying

Follow these steps in order whenever the user asks to commit, push, release or deploy. Skip only the steps they did not ask for.

1. **Check migration numbers.** `ls db/migrations | tail`. Every new file needs its own number, the next one after the highest. Two files must never share a number. If they do, renumber the one that has not run on live yet. Check with the live migrations query in `LOCAL.md`. Migrations are tracked by filename, so never rename one that has already run there. Update every comment and doc that names the old number (`grep -rn "<old number>" api web db docs HANDOFF.md`).
2. **Run the checks.** `python3 scripts/check.py`: typecheck, API tests, web build, SQL tests and the API's database tests, all at once (under 3 minutes). Do not run them one after another, that takes more than twice as long. Needs Postgres 18 on the PATH (cloud sessions have it there; on a Mac `$(brew --prefix postgresql@18)/bin`). Stop if any fail.
3. **Commit and push main.** `git push origin main`.
4. **Pick the version.** `git tag --sort=-v:refname | head -1`, then bump the patch number (v0.2.26 -> v0.2.27) unless the user says otherwise. In `CHANGELOG.md`, rename "Unreleased" to `## vX.Y.Z (YYYY-MM-DD)`, put a new empty "Unreleased" above it, then commit and push that to main. That push is the release: only do it when the user asked for one.
5. **The tag is made by GitHub. Never push a tag or run `gh release create`** (the one exception: `speech-model-*` releases, which hold the speech model CRMs download; never change or delete those). Once CI passes on main, the Release workflow (`.github/workflows/release.yml`) tags the new version in `CHANGELOG.md` and starts the Images workflow on the tag, whose `release` job creates the GitHub release, with `docker-compose.yml` and `install.sh` attached. If a release already exists, that job fails and `./scripts/deploy.sh` stops on the failure. If the tag is there but Images never started on it: `gh workflow run images.yml --ref vX.Y.Z`.
6. **Wait for the release.** `gh run list --repo profitpad-inc/profitpad-crm --branch vX.Y.Z`, then `gh run watch <id> --repo profitpad-inc/profitpad-crm --exit-status`. Confirm the assets: `gh release view vX.Y.Z --repo profitpad-inc/profitpad-crm --json assets -q '.assets[].name'` should list `docker-compose.yml` and `install.sh`.
   - Recovery if a release was created by hand: `gh release delete vX.Y.Z --repo profitpad-inc/profitpad-crm --yes` (the tag stays), then `gh run rerun <id> --repo profitpad-inc/profitpad-crm --failed`.
7. **Destructive migrations** (retyping columns, deleting data or properties): ask the user before deploying, then back up both databases with the commands in `LOCAL.md` (Backups), and check that each dump has data.
8. **Deploy.** `./scripts/deploy.sh` deploys origin/main to the live CRM (crm.profitpad.com). `./scripts/deploy.sh defense` deploys the newest release to the defense CRM (crm.defense.profitpad.com). `./scripts/deploy.sh health` does the same for the health CRM (crm.health.profitpad.com, Strict mode on). `./scripts/deploy.sh sandbox` does the same for the public sandbox CRM (sandbox.profitpad.com), and also copies its reset script, timer and sample data script from the release's commit; its first install is `./scripts/deploy.sh sandbox --setup` (once only). `./scripts/deploy.sh sandbox --main` deploys origin/main to it without a release (the next one without `--main` goes back to the newest release), and `--keys` copies the live CRM's keys to it again. Each one waits for CI and Images and stops if either failed. The live deploy also waits on the tag's Images run when main and the tag are on the same commit, so do step 6 first. Run each in the foreground with a 10 minute timeout. The dev CRM (devcrm.profitpad.com) has no script: after the release is out, call `restart_and_update_crm` on its own MCP connector (ProfitPad Dev CRM), then `get_update_status` until it says ok. It backs up its database first.
9. **Verify.** Each deploy ends with `done: <target> runs <commit>`. Check that the new migrations ran on both databases (the `meta.migrations` queries in `LOCAL.md`). Check that both sites return 200 (`curl -s -o /dev/null -w '%{http_code}' <url>`).
10. **Record it.** In `HANDOFF.md`, "Where we're at", update the table of what each CRM runs and remove what is no longer uncommitted (replace, do not append). At the top of the log in `docs/history.md`, add one short entry: the version, the commits, the backups and what was verified.

## Marking a release stable

- Weekly maintenance on clients' own servers, and new installs, get only the release in `deploy/install/stable.txt`. Change it only when the user says which release is stable, in those words; never as part of a release.
- `./scripts/mark-stable.sh X.Y.Z` checks the release and changes the file; then commit and push that file to main. It reaches clients' servers by itself on the next quiet night after Sunday, so say so before pushing.
- A bad stable release: mark the previous one again (or `none`), which stops others from getting it. CRMs that have it stay on it (migrations only go forward), so they need a fixed release marked stable.

## Sandbox CRM

- sandbox.profitpad.com is a public demo install on the live server, in its own folder, containers (`pc-sandbox-*`), volumes (`pcrm_sandbox_*`) and database. Anyone who signs in is an admin. Never point it at, or copy data from, the live, defense or health databases. Details in `docs/sandbox.md`; server values in `LOCAL.md`.
- Wipe and refill it now (asks nothing, deletes everything in the sandbox only): `ssh <host from LOCAL.md> sudo systemctl start profitpad-sandbox-reset`, log with `journalctl -u profitpad-sandbox-reset`. The timer `profitpad-sandbox-reset.timer` does it every Sunday at 00:00 UTC.
- Its locks are in `api/src/sandbox-mode.ts` (`requireNotSandbox`) and are tested in `api/src/sandbox-mode.test.ts`. A new setting that holds a provider key, connects an account or payments, or adds a connection needs a `requireNotSandbox` call and a test there.

## UI wording

- When text names a path through menus, pages or buttons, join the steps with ` > `, for example "Settings > Connected apps" or "Settings > Option lists". Never join them with a comma ("Settings, Connected apps").
