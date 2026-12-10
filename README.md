# Alineo

An open-source OKR workspace inspired by Betterworks. Connect company, team and
individual objectives, measure key results and keep a history of progress,
confidence, notes and corrections.

Alineo is a [Neander](https://neander.ai) template application. Start from its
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

A company starts on the public homepage. Use the link sent to your work email
to choose a password, then sign in and name the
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
Hosted startup requires the account-link URL provisioned by Neander Identity
Platform. The link service selects the authentication tenant from the verified
workload identity for the deployment. The published verification recipe checks
that users receive links and can redeem them through Alineo.

In Neander’s deployment environment, set the optional
`ALINEO_PRIORITY_INVITATION_WORKSPACES` input to a comma-separated list of
workspace IDs before publishing. This reserves 30 of the shared sender’s
300 daily invitation attempts for those workspaces. The reserved capacity stays
unallocated until an operator configures an existing workspace. Admins can copy
private invitation links when a delivery limit is reached.

### Enable daily reminders after publishing

Once the publication is ready and its managed Scheduler resources exist, the
Neander deployment operator can enable the daily 09:00 UTC reminder sweep.
Use a scheduling token derived for the exact published origin. The
Clone Lab reads `.neander/certify-inputs.json` from the candidate commit and
accepts `ALINEO_SWEEP_KEY` only for Alineo and only as a generated staging
input. Its targeted test runs manifest validation and captures the Docker
invocation for a fictional staging origin. It checks that the derived token
matches that exact origin, that the root key is absent from the subprocess
environment values, and that no root-key variable is passed to the container.
The certifier forwards only the explicitly named probe variables with Docker's
`--env` option. The pinned test passed using the shared SDK revision declared
by Clone Lab's CI. [Pinned test](https://github.com/neanderhq/clone-lab/blob/956bf123ab9ad053d4cba6b363d1521fa29f937b/tests/test_live_certifier.py#L146-L169) · [Pinned runner](https://github.com/neanderhq/clone-lab/blob/956bf123ab9ad053d4cba6b363d1521fa29f937b/scripts/certify-staged-template.py#L114-L168)

```sh
printf 'Authorization: Bearer %s\n' "$NEANDER_CERTIFICATION_ALINEO_SCHEDULE_TOKEN" |
  curl --fail-with-body --header @- --json '{"enableDaily":true}' \
    "${ALINEO_APP_URL%/}/api/reminders/sweep"
```

The response is `{"status":"enabled"}`. Repeating the request updates the same
schedule. Workspace admins can still run a manual sweep for their workspace.

`.neander/template.yaml` owns library metadata, fictional seed commands and the
committed gallery. Neander's private publisher verifies an exact GitHub commit,
scans the tested image, and registers immutable image digests and screenshots.
Public app CI has no cloud credentials or private publisher code. Source stays in
GitHub; publication does not copy a live database or deploy a user application.

[Source attribution](docs/source-attribution.md) · [Security](SECURITY.md) · [MIT license](LICENSE)
