#!/usr/bin/env node
// Reconciles the two pieces of qm org state that have no file, env var or CLI
// knob -- they live in Postgres and the only writer is core's admin API:
//
//   1. the org_admin grants named by ADMIN_GRANTS. Core seeds admin_grants from
//      that variable ONLY while the table is empty (admin/admin-grant-store.ts),
//      so on any box past its first boot ADMIN_GRANTS is inert and a newly
//      listed admin silently gets nothing.
//   2. approved_harness_configs -- the list the web chat's harness picker shows.
//      Unset means [HARNESS], i.e. pi alone, even though the core image already
//      ships the claude, codex and opencode CLIs.
//
// Auth is deliberately fiddly on core's side: /v1/admin/* wants source auth
// (HMAC over "METHOD\npath\nbody" with CORE_SIGNING_SECRET) AND, because core
// runs with NODE_ENV=production, a portal-identity token naming a principal
// that already holds a grant. So the first listed principal core accepts is
// used to grant the rest -- bootstrapping from nothing is impossible by design,
// which is what ADMIN_GRANTS' first-boot seed is for.
//
// Everything sensitive arrives in the environment (argv is world-readable in
// `ps` and echoed by Ansible on failure) and nothing sensitive is printed.
//
// Env: QM_API QM_ORG QM_ADMIN_GRANTS QM_HARNESS_IDS
//      CORE_SIGNING_SECRET PORTAL_IDENTITY_SECRET
import { createHmac } from "node:crypto";

const { QM_API, QM_ORG, QM_ADMIN_GRANTS, QM_HARNESS_IDS } = process.env;
const scope = `org:${QM_ORG}`;
const mac = (secret, data) => createHmac("sha256", secret).update(data).digest();

const principals = QM_ADMIN_GRANTS.split(",")
  .map((entry) => entry.trim())
  .filter((entry) => entry.endsWith(":org_admin"))
  .map((entry) => entry.slice(0, -":org_admin".length).trim())
  .filter(Boolean);

async function call(actor, method, path, payload) {
  const body = payload === undefined ? "" : JSON.stringify(payload);
  const ts = Math.floor(Date.now() / 1000);
  const claims = Buffer.from(JSON.stringify({ p: actor, exp: Date.now() + 60_000 })).toString("base64url");
  const res = await fetch(QM_API + path, {
    method,
    headers: {
      ...(body ? { "content-type": "application/json" } : {}),
      "x-timestamp": String(ts),
      "x-signature": "v0=" + mac(process.env.CORE_SIGNING_SECRET, `v0:${ts}:${method}\n${path}\n${body}`).toString("hex"),
      "x-portal-identity": claims + "." + mac(process.env.PORTAL_IDENTITY_SECRET, claims).toString("base64url"),
    },
    ...(body ? { body } : {}),
  });
  return { status: res.status, text: await res.text() };
}

const isAdmin = async (actor) => {
  const r = await call(actor, "GET", "/v1/admin/whoami");
  return r.status === 200 && JSON.parse(r.text).isAdmin === true;
};

// Index, never the address itself: these are people's email addresses and this
// output lands in Ansible logs.
const admins = [];
for (const [i, p] of principals.entries()) if (await isAdmin(p)) admins.push(i);

if (!admins.length) {
  console.error(
    `none of the ${principals.length} principal(s) in qm_admin_grants holds an org_admin grant. ` +
      "ADMIN_GRANTS seeds the grant table only while it is empty, so it cannot help on a box that " +
      "has already booted: grant one of them from the admin UI, or revoke every grant and re-run.",
  );
  process.exit(2);
}

const actor = principals[admins[0]];
let changed = false;

for (const [i, p] of principals.entries()) {
  if (admins.includes(i)) continue;
  const r = await call(actor, "POST", "/v1/admin/grants", { principalId: p, role: "org_admin", scopeId: scope });
  if (r.status !== 200) throw new Error(`granting principal #${i + 1}: ${r.status} ${r.text}`);
  console.log(`granted org_admin to principal #${i + 1} of qm_admin_grants`);
  changed = true;
}

// Whole-value replace, so this is a no-op whenever it already matches. Compared
// first so a re-run does not report a change it did not make.
const before = await call(actor, "GET", `/v1/admin/scopes/${scope}`);
if (before.status !== 200) throw new Error(`reading scope config: ${before.status} ${before.text}`);
const want = JSON.parse(QM_HARNESS_IDS);
const have = JSON.parse(before.text).approvedHarnesses ?? null;
if (JSON.stringify(have) !== JSON.stringify(want)) {
  const r = await call(actor, "PUT", `/v1/admin/scopes/${scope}/approved-harnesses`, { ids: want });
  if (r.status !== 200) throw new Error(`approving harnesses: ${r.status} ${r.text}`);
  console.log(`approved harnesses: ${want.join(", ")}`);
  changed = true;
}

// "none", not "unchanged": Ansible matches this with a substring test, and
// "unchanged" contains "changed".
console.log(changed ? "RESULT=changed" : "RESULT=none");
