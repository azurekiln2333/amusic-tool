# Migration design

GitHub becomes the durable source of truth. Preserve original commits, bootstrap main at the existing committed baseline, and integrate the reviewed dirty working tree and delivery configuration through a feature PR. Keep old source intact until cloud checks pass and destination verification finishes.

The main coordinator owns Git mutations, publication, task planning and final evidence. Four Herdr Pi peers own independent source audit, ignore/portable Trellis configuration, GitHub workflow, and project/signing policy responsibilities. No peer changes unrelated files or reverts another peer's work.

Use existing package scripts in GitHub-hosted jobs. Derive action pins and execution/signing restrictions from qflistudio-next while retaining the web/server architecture. Determine applicable certificate contract through read-only reference inspection; never copy private signing secrets into this public repository.

Durable configuration is tracked; machine state and private music sources remain excluded from public history. Inventory and hash local user data, copy it privately into destination when required, excluding caches/build outputs. Temporary reports and safety snapshots belong under E:/MyNewProjects/Temp/music-tool-migration-20261205.

Rollback relies on intact old checkout and original commits. No reset of dirty work, history rewriting, or file deletion. Clone final main from GitHub into empty destination and reconcile fast-forward changes only.
