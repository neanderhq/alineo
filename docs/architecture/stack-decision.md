# Stack

Alineo uses Next.js App Router, React, TypeScript and the shared shadcn 1.0.0
foundation. Neander's tenant-scoped Identity Platform owns authentication and
password recovery. Alineo owns its per-workspace permissions, business identities
and hash-only application sessions in PostgreSQL. Linking an unbound historical
profile requires mailbox password recovery in the assigned tenant.

Neander supplies Neon, SES and EventBridge Scheduler. The application sends
invitations and notification emails through SES. An admin can enable the
declared daily sweep. The scheduled function calls the application, which owns
reminder evaluation and deduplication. The public health probe remains
database-free. Migrations and sample-data initialization are explicit.
