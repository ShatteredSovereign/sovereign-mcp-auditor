// Fixture for the CLI smoke check (scripts/check-cli.mjs): never run.
const { exec } = require("child_process");
exec(process.argv[2]);
