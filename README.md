# Neander Goals & OKRs

An open-source OKR workspace inspired by Betterworks. Connect company, team and
individual objectives, measure key results and keep a history of progress,
confidence, notes and corrections.

Neander Goals & OKRs is a [Neander](https://neander.ai) template application. Start from its
source, customize your own project and deploy through ordinary Publish. The
MIT-licensed app is independent of Betterworks and is not affiliated with it.

## What is included

- Company workspaces, teams and Admin, Manager and Member roles.
- Quarterly/custom cycles, aligned objectives and numeric, percentage, currency
  and binary key results.
- Company, team and restricted visibility, with explicit viewers/editors and
  server-side permissions.
- Check-in history, confidence, notes, blockers, backdated updates and linked
  corrections; comments, mentions and in-app notifications.
- A direct-report check-in queue with risk and cadence flags, private review
  marks and in-app requests.
- Private saved report filters and permission-filtered CSV exports.
- Batch check-ins for up to 20 results in one open cycle, with a preview and
  one confirmation.
- Admin CSV imports, cycle carry-forward and archive/restore.
- Admin JSON backup export and an explicit operator restore tool.

A company starts on the public homepage. Verify your work email, name the
workspace and invite a contributor. The first administrator owns the workspace
and its open quarter. Additional people enter through role-bound invitations.

## Verify locally

Use Node 24.22.3, pnpm 11.18.0, Docker and disposable PostgreSQL. Runtime pins
are in `mise.toml`. Local verification uses the official Firebase Auth emulator
and fictional SES and Scheduler protocol fixtures. See [testing](docs/testing.md)
and [development](docs/development.md).

## Deploy and customize

`.neander/compose.yaml` is the normal Neander publishing recipe. It declares
managed PostgreSQL, Identity Platform, SES, Scheduler, the public origin, a generated callback key and a separately run
Drizzle migration profile. The image runs as an unprivileged user and exposes the
public, database-free `/api/health` endpoint. Builds do not need live credentials.

In Neander’s deployment environment, set the optional
`ALINEO_PRIORITY_INVITATION_WORKSPACES` input to a comma-separated list of
workspace IDs before publishing. This reserves 30 of the shared sender’s
300 daily invitation attempts for those workspaces. The reserved capacity stays
unallocated until an operator configures an existing workspace. Admins can copy
private invitation links when a delivery limit is reached.

### Daily reminders after publishing

Once the publication is ready and its managed Scheduler resources exist, Neander Goals & OKRs
turns on its daily 09:00 UTC reminder sweep by itself. Each server instance
checks the schedule in the background after it starts and creates or updates it
idempotently, so startup never waits for the Scheduler. The log line
`Neander Goals & OKRs daily reminders: enabled` confirms it. `unavailable` means managed
scheduling is not provisioned yet; the next start tries again.

A workspace admin can schedule one reminder run for their own workspace with
`POST /api/reminders/sweep` and `{"scheduleSweep":true}`. The response is
`{"status":"scheduled","at":"…"}`. The run starts about two minutes later
through the managed Scheduler and the declared `reminder-sweep` function, and it
only touches that workspace. A retry returns the same accepted schedule while
it is still due to run. A request already being scheduled returns HTTP 409.
Workspace scheduling shares a deployment-wide limit of 10 attempts per rolling
minute. When it is full, new requests return HTTP 429 with a retry interval.
Admins can still run a manual sweep for their workspace from the Cycles page.

An operator who holds the deployment's scheduling token can still enable the
daily sweep, and optionally an immediate run for all workspaces, with
`{"enableDaily":true,"runInitialSweep":true}` and that token as a bearer
credential. Clone Lab certification needs no token. It signs up a fictional
admin and schedules a run for its own workspace.

`.neander/template.yaml` owns library metadata, fictional seed commands and the
committed gallery. Neander's private publisher verifies an exact GitHub commit,
scans the tested image, and registers immutable image digests and screenshots.
Public app CI has no cloud credentials or private publisher code. Source stays in
GitHub; publication does not copy a live database or deploy a user application.

[Source attribution](docs/source-attribution.md) · [Security](SECURITY.md) · [MIT license](LICENSE)
