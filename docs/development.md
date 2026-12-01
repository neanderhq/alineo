# Development

Alineo uses Next.js App Router, React/TypeScript, the shadcn 1.0.0 foundation
and Drizzle/PostgreSQL. Keep repository and runtime checks working with the
pinned Node and pnpm versions.

Use a disposable PostgreSQL database for local verification. The maintained
`compose.dev.yaml` supplies a loopback database for tests. Neander preview and
publish read `.neander/compose.yaml` and provision the runtime bindings. See
[testing](testing.md) for the local Firebase Auth emulator, fictional AWS
protocol endpoints and built-runtime command. Avoid running fixtures against
company data.

Verify typed source, the build, migration and seed. Keep email and scheduling
calls server-side and use the managed workload identities. Never write
credentials, invitation bearer links, sessions or workspace backups into Git.
See [backup and recovery](backup-and-recovery.md) before changing restore.
