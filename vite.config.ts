import vinext from "vinext";
import { defineConfig, loadEnv } from "vite";
import hostingConfig from "./.openai/hosting.json" with { type: "json" };
import { sites } from "./scripts/sites-vite-plugin.ts";

const SITE_CREATOR_PLACEHOLDER_DATABASE_ID =
  "00000000-0000-4000-8000-000000000000";

// For a manual Cloudflare deploy, build with the real D1 database id (printed by
// `npx wrangler d1 create`) in CYBERSURAKSHA_D1_DATABASE_ID. Local development and
// managed hosting leave both unset and keep the placeholder, which they replace.
const D1_DATABASE_ID =
  process.env.CYBERSURAKSHA_D1_DATABASE_ID || SITE_CREATOR_PLACEHOLDER_DATABASE_ID;
const D1_DATABASE_NAME = process.env.CYBERSURAKSHA_D1_DATABASE_NAME || "site-creator-d1";
// The Worker that `wrangler deploy` (or a Cloudflare Git build) publishes to. Without this the build
// falls back to the package name, which is a different Worker. Set it for every real deploy.
const WORKER_NAME = process.env.CYBERSURAKSHA_WORKER_NAME;
const accountEmailEnabled = process.env.CYBERSHIKSHA_ENABLE_ACCOUNT_EMAIL
  ? process.env.CYBERSHIKSHA_ENABLE_ACCOUNT_EMAIL === "1"
  : WORKER_NAME === "cybershiksha";

const { d1, r2 } = hostingConfig;

// macOS Seatbelt blocks FSEvents, so Codex previews need polling for HMR.
const isCodexSeatbeltSandbox = process.env.CODEX_SANDBOX === "seatbelt";

const localBindingConfig = {
  ...(WORKER_NAME ? { name: WORKER_NAME } : {}),
  main: "./worker/index.ts",
  assets: { binding: "ASSETS", run_worker_first: ["/audio/cyber/*"] },
  compatibility_flags: ["nodejs_compat"],
  ...(accountEmailEnabled ? {
    send_email: [{
      name: "SCHOOL_ACCOUNT_EMAIL",
      ...(WORKER_NAME === "cybershiksha" ? { allowed_sender_addresses: ["no-reply@accounts.cybershiksha.eevsec.com"] } : {}),
    }],
    triggers: { crons: ["* * * * *"] },
  } : {}),
  d1_databases: d1
    ? [
        {
          binding: d1,
          database_name: D1_DATABASE_NAME,
          database_id: D1_DATABASE_ID,
        },
      ]
    : [],
  r2_buckets: r2
    ? [
        {
          binding: r2,
          bucket_name: "site-creator-r2",
        },
      ]
    : [],
};

export default defineConfig(async ({ command, mode }) => {
  const ownerVars = command === "serve" && mode === "development"
    ? loadEnv(mode, process.cwd(), ["CYBERSHIKSHA_OWNER_ENABLED", "CYBERSHIKSHA_OWNER_EMAIL",
      "CYBERSHIKSHA_OWNER_PASSWORD_HASH", "CYBERSHIKSHA_OWNER_AUTHENTICATOR_SECRET", "CYBERSHIKSHA_OWNER_STORAGE_SECRET",
      "CYBERSHIKSHA_ACTIVATION_ORIGIN", "CYBERSHIKSHA_ACTIVATION_FROM", "CYBERSHIKSHA_ACTIVATION_SECRET"])
    : {};
  // Keep Wrangler and Miniflare state project-local. These are non-secret tool
  // settings; application environment belongs in ignored `.env*` files.
  process.env.WRANGLER_WRITE_LOGS ??= "false";
  process.env.WRANGLER_LOG_PATH ??= ".wrangler/logs";
  process.env.MINIFLARE_REGISTRY_PATH ??= ".wrangler/registry";

  // Wrangler snapshots its log path while the Cloudflare plugin is imported.
  const { cloudflare } = await import("@cloudflare/vite-plugin");

  // `.wrangler/` is live Miniflare runtime state, not source, so watching it is
  // pointless — and on this project's NFS-backed /scratch it is actively fatal.
  // Killing a workerd process that still holds the D1 SQLite file makes NFS
  // silly-rename it to `.nfsXXXX`; chokidar then tries to watch that stub and
  // throws `UNKNOWN: watch ... errno -116`, which kills the whole dev server at
  // startup with a stack trace that points at Vite rather than at the cause.
  const ignored = ["**/.wrangler/**", "**/.nfs*"];

  // On Torch the server runs on one compute node while files are edited from
  // another, and NFS never delivers inotify events across nodes — the server
  // kept serving a stale curriculum for an hour. devserver.sbatch sets this.
  const pollNfs = process.env.CYBERSURAKSHA_WATCH_POLL === "1";

  return {
    server: {
      ...(isCodexSeatbeltSandbox || pollNfs
        ? { watch: { useFsEvents: false, usePolling: true, interval: 1500, ignored } }
        : { watch: { ignored } }),
      // STORY_NO_HMR=1: parallel browser QA runs share one server; without HMR an edit in one
      // chapter can't reload another run's page. Each page load still gets the latest code.
      ...(process.env.STORY_NO_HMR === "1" ? { hmr: false } : {}),
    },
    plugins: [
      vinext(),
      sites(),
      cloudflare({
        viteEnvironment: { name: "rsc", childEnvironments: ["ssr"] },
        config: {
          ...localBindingConfig,
          vars: ownerVars,
        },
        // Browser QA for content-only work must not open or migrate a
        // developer's persisted D1 state. Normal local development keeps the
        // existing project-local persistence behaviour.
        persistState: process.env.CYBERSURAKSHA_EPHEMERAL_WORKERS === "1" ? false : true,
      }),
    ],
  };
});
