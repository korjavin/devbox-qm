# devbox-qm — Devbox Infrastructure as Code (IaC) 🚀

[![Terraform](https://img.shields.io/badge/Terraform-v1.5+-purple.svg)](https://www.terraform.io/)
[![Ansible](https://img.shields.io/badge/Ansible-v2.15+-red.svg)](https://www.ansible.com/)
[![Docker](https://img.shields.io/badge/Docker-v26+-blue.svg)](https://www.docker.com/)
[![Traefik](https://img.shields.io/badge/Traefik-v3.6-00D3A9.svg)](https://traefik.io/)
[![Portainer](https://img.shields.io/badge/Portainer-CE-13BEF9.svg)](https://www.portainer.io/)

An **Infrastructure as Code (IaC)** repository for spinning up and provisioning a full-featured AI development machine from scratch on **Hetzner Cloud** or **DigitalOcean**, running the [**qm**](https://github.com/yc-software/qm) multiplayer agent harness as its application stack.

Ported from [devbox-infra](https://github.com/korjavin/devbox-infra) — the devbox half (Terraform, Ansible, Traefik/Portainer/stash core infra, AI toolchain) is unchanged; `stacks/omniagent/` is replaced by the `qm_stack` Ansible role.

**Read [🎯 Threat Model / Who This Is For](#-threat-model--who-this-is-for) before you deploy it.** This box is deliberately unsafe by design.

---

## 🎯 Threat Model / Who This Is For

This is a **single-tenant personal devbox**. It is not a hardened or multi-tenant environment, and it is not trying to be.

**The core tradeoff:** `agy` is hard-wired to `--dangerously-skip-permissions` ([`bin/agy`](bin/agy), plus the shell aliases in [`ansible/roles/user_dotfiles/tasks/main.yml`](ansible/roles/user_dotfiles/tasks/main.yml)). It runs as a member of the `docker` group — which is root-equivalent — on a host that also holds your Hetzner, Cloudflare and GitHub tokens (`stash`, `~/.config/gh`, `wrangler`). `claude` and `codex` are installed beside it with the same access.

**A single prompt injection — from a fetched web page, a dependency README, an issue body — escalates to full cloud account takeover.** No sandbox stands between an agent and your credentials. That is the deal.

That is a defensible tradeoff for a box whose owner understands it and accepts it. If you did not consciously opt into it, this repo is not for you.

Other things you should know before running it:

* **Supply chain.** `curl | bash` remains for [uv](https://astral.sh) and NodeSource — neither ships an apt repo — now at least under `set -o pipefail`. The 3 Go tools and 5 global npm packages in [`ansible/roles/devtools/defaults/main.yml`](ansible/roles/devtools/defaults/main.yml) intentionally track `latest`, because agent CLIs ship near-daily and pins rot faster than they protect. **A compromise of any of those 8 upstreams is root on the box.** Pinning is a one-line edit per tool in that file (and the matching `*_VERSION` / `NPM_PACKAGES` env vars for [`bin/update-tools`](bin/update-tools)) — set a real version, re-run the playbook. The toolchain now installs **per-user** into `~/.local` (nothing the agent runs needs root, and the devbox account is not in the `sudo` group) — but a compromised upstream still runs as the user that holds your cloud tokens, which is the part that matters.
* **cloudflared is trust-on-first-use.** The `cloudflared-linux-amd64` binary is sha256-verified against `cloudflared_sha256` before landing in `~/.local/bin`, but Cloudflare publishes no checksum or signature file — the hash was recorded from a download. It defends against *later* tampering, not against a compromise at the moment of recording.
* **Portainer holds a read-write `docker.sock`**, which is root on the host. It sits behind Traefik basic auth, but a Portainer compromise is still full host compromise. A socket-proxy was considered and declined *for Portainer specifically* — it needs broad socket access to manage stacks at all. Traefik is the opposite case and **no longer touches the socket**: it reads the container list through a default-deny `docker-socket-proxy` (`CONTAINERS=1`, everything else off) on an internal network.
* **Membership in the `docker` group is still root-equivalent.** `docker run -v /:/host` is a short path from the agent to host root. Closing that needs rootless Docker, which this repo does not do.
* **The qm stack inherits all of the above, and adds its own.** `ANTHROPIC_API_KEY` and `RESEND_API_KEY` are hard-required by `qm up`, so when you do not supply them the role writes a **random placeholder** rather than failing the provision: the portal comes up and answers, but model calls 401 and no sign-in email is ever delivered. The playbook prints a warning naming each one. Separately, `qm up` publishes core on host port `18080`, web-ui on `18082` and admin on `18083`, all bound to `0.0.0.0` — the qm CLI offers no way to bind them to loopback. Nothing but the cloud firewall (which opens only 22/80/443 and the mosh range) stands between core's API and the internet. **If you change `allowed_ssh_cidrs` or the firewall rules, check those three ports.** `18083` is the newest of them: the admin surface is reachable there without the portal's sign-in in front of it, though it still refuses anything without a portal-identity token signed with `PORTAL_IDENTITY_SECRET`.
* **SSH is open to the internet by default.** `allowed_ssh_cidrs` exists but defaults to `["0.0.0.0/0", "::/0"]` — it is opt-in hardening, not a fix on its own. Password auth is off and fail2ban is installed (`harden_ssh: true`, [`ansible/roles/system/defaults/main.yml`](ansible/roles/system/defaults/main.yml)).

> A previous `claude-ivan` "sandbox" alias was removed: its `bwrap --dev-bind / /` bind-mounted the whole filesystem read-write and only swapped `~/.claude`. It read like isolation and was not. Nothing replaced it — there is no sandbox here.

---

## 📐 System Architecture

```
                                  ┌───────────────────────────────────────────────┐
                                  │      Terraform (Hetzner Cloud / DigitalOcean) │
                                  └───────────────────────┬───────────────────────┘
                                                          │ 1. Provisions Compute Instance & Firewall
                                                          ▼
                                  ┌───────────────────────────────────────────────┐
                                  │           Ansible Provisioner Playbook         │
                                  └───────────────────────┬───────────────────────┘
                                                          │ 2. Deploys Environment & Runtimes
        ┌─────────────────────────────────────────────────┼─────────────────────────────────────────────────┐
        ▼                                                 ▼                                                 ▼
┌──────────────────────────────┐        ┌──────────────────────────────┐        ┌──────────────────────────────┐
│  AI & Developer CLI Suite    │        │ Your Dotfiles (all opt-in,   │        │  Decoupled Core Infrastructure│
├──────────────────────────────┤        │ OFF unless you pass a repo)  │        ├──────────────────────────────┤
│ • Claude Code (@anthropic)   │        ├──────────────────────────────┤        │ • Traefik v3 Reverse Proxy   │
│ • Antigravity CLI (agy YOLO) │        │ • System Dotfiles (yadm)     │        │   (Automatic Let's Encrypt   │
│ • Codex CLI (@openai)        │        │   -e dotfiles_repo=...       │        │    HTTP->HTTPS Certificates) │
│ • Jules CLI (@google)        │        │ • Neovim Config              │        │ • Portainer CE               │
│ • Cloudflare CLI (cloudflared)│       │   -e nvim_repo=...           │        │   (Container & Stack UI)     │
│ • Cloudflare Workers (wrangler│       │ • Claude Skills Framework    │        │ • Shared `traefik_proxy` Net │
│ • Task Manager: beads (bd)   │        │   -e claude_skills_repo=...  │        └──────────────┬───────────────┘
│ • Go utilities: ralphex,     │        │ • Shell Customizations       │                       │ Routes Apps
│   revdiff                    │        │ • Docker Container Logrotate │                       ▼
│ • VCS CLI: gh, glab          │        └──────────────────────────────┘        ┌──────────────────────────────┐
│ • Dev Runtimes: Go, Node 24, │                                                │      qm Application Stack    │
│   uv, curl, npm, pnpm        │                                                ├──────────────────────────────┤
│ • Remote Shell: mosh + tmux  │                                                │ qm-<org>-portal  (front door)│
│ • Updater: bin/update-tools  │                                                │ qm-<org>-web-ui / -auth      │
└──────────────────────────────┘                                                │ qm-<org>-core   / -pg        │
                                                                                └──────────────────────────────┘
```

---

## 📂 Repository Structure

```
.
├── bin/                      # Custom Executable Utility Scripts
│   ├── update-tools          # One-shot updater script for all CLI tools
│   ├── kv                    # CLI helper for the loopback-only stash server
│   └── agy                   # YOLO-mode wrapper for Antigravity CLI
├── terraform/                # Infrastructure Provisioning (Terraform)
│   ├── main.tf               # Orchestrates cloud provider module selection
│   ├── providers.tf          # Provider configs (Hetzner hcloud & DigitalOcean)
│   ├── variables.tf          # Input variable definitions
│   ├── outputs.tf            # Server IP & SSH helper outputs
│   ├── terraform.tfvars.example
│   └── modules/
│       ├── hetzner/          # Hetzner Cloud (hcloud_server + firewall + SSH key)
│       └── digitalocean/     # DigitalOcean (droplet + firewall + SSH key)
├── ansible/                  # Server Configuration & Setup (Ansible)
│   ├── inventory.ini         # Host inventory file
│   ├── playbook.yml          # Main orchestration playbook
│   └── roles/
│       ├── system/           # Node 24 LTS, Go, mosh, tmux, nvim, gh, glab, curl, logrotate
│       ├── docker/           # Docker Engine, Compose plugin, container logrotate rules
│       ├── devtools/         # claude-code, codex, jules, wrangler, cloudflared, ralphex, revdiff, agy, uv
│       ├── user_dotfiles/    # Optionally clones YOUR nvim / skills / yadm repos (off by default)
│       ├── infra_stacks/     # Generates /opt/infra/.env, deploys Traefik + Portainer + stash
│       └── qm_stack/         # Scaffolds + deploys the qm application stack (off unless qm_host is set)
│           └── files/qm-admin-bootstrap.mjs  # Reconciles admin grants + the harness picker over core's admin API
└── stacks/                   # Docker Compose Stacks
    └── core-infra/           # Traefik v3 + Portainer CE + stash (see .env.example)
```

There is no `stacks/qm/`: qm is not a compose project. Its CLI creates containers itself with plain `docker run`, so it is driven from Ansible rather than from a compose file — see [the qm section](#-qm-application-stack).

---

## 🛠 Included Tooling & Utilities

### 1. Dedicated `update-tools` Utility ([`bin/update-tools`](bin/update-tools))
Automated maintenance script installed to `~/.local/bin/update-tools`. Keeps all developer CLI tools up to date:

```bash
# Update all installed tools (npm packages, Go binaries, cloudflared, apt packages,
# and the qm stack)
update-tools

# Just the qm stack: re-resolve @yc-software/qm, `qm up`, re-attach to traefik_proxy
update-tools qm

# Check status and current installed versions
update-tools status
```

### 2. Secret Management with `stash` (`umputun/stash`) & `kv` CLI ([`bin/kv`](bin/kv))
Lightweight secret storage server (`umputun/stash`) running in the core Docker infra, **bound to `127.0.0.1:8080`** and not exposed through Traefik. Includes a CLI helper `kv` installed to `~/.local/bin/kv`.

This allows autonomous AI agents operating on the devbox (Claude Code, AGY, Codex) to fetch keys dynamically for managing Portainer stacks and Cloudflare DNS records:

```bash
# Store agent secrets in stash
kv set secrets/portainer_api_key "ptr_v1_..."
kv set secrets/cloudflare_api_token "cf_..."
kv set secrets/github_token "ghp_..."

# Retrieve secrets
kv get secrets/portainer_api_key
kv get secrets/cloudflare_api_token

# List all stored agent secrets
kv ls secrets/

# Example: Exporting credentials for agent scripts
export PORTAINER_API_KEY=$(kv get secrets/portainer_api_key)
export CLOUDFLARE_API_TOKEN=$(kv get secrets/cloudflare_api_token)
```

---

## 🚦 Quickstart Deployment Guide

### Phase 1: Provision Cloud Instance with Terraform

1. Navigate to the terraform directory:
   ```bash
   cd terraform
   cp terraform.tfvars.example terraform.tfvars
   ```

2. Edit `terraform.tfvars` with your cloud credentials:
   ```hcl
   provider_choice = "hetzner" # "hetzner" or "digitalocean"
   hcloud_token    = "YOUR_HETZNER_API_TOKEN"
   server_name     = "devbox-main"
   location        = "nbg1"    # Hetzner: nbg1, fsn1, hel1; DO: fra1, nyc1
   server_type     = "cx33"    # Hetzner: cx33 (4c/8G, nbg1 only); DO: s-2vcpu-4gb
   ssh_public_key  = "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5..."

   # Optional but recommended. Defaults to the whole internet.
   # allowed_ssh_cidrs = ["1.2.3.4/32"]
   ```
   Both providers get an equivalent firewall (Hetzner `hcloud_firewall`, DigitalOcean `digitalocean_firewall`): SSH restricted to `allowed_ssh_cidrs`, plus 80/443 and the mosh UDP range 60000-61000 open to the world.

   Hetzner retires server types per location and an unavailable type only fails at
   `apply` time: `cpx21`/`fsn1` can no longer be ordered, and `cx33` exists in `nbg1`
   only. Check before changing them:
   ```bash
   curl -H "Authorization: Bearer $HCLOUD_TOKEN" https://api.hetzner.cloud/v1/datacenters
   ```

3. Initialize and apply Terraform:
   ```bash
   terraform init
   terraform apply
   ```
   *Take note of the outputted `server_ip`.*

> ⚠️ **`terraform.tfstate` stores `hcloud_token` / `digitalocean_token` in plaintext**, alongside your SSH public key — `sensitive = true` hides them from CLI output, not from state. This repo's `.gitignore` covers `*.tfstate` and `*.tfvars`, so nothing leaks here, but quickstarts get copied into repos with different ignore rules. Keep state local, or use an encrypted remote backend.

---

### Phase 2: Configure Machine with Ansible

1. Navigate to the ansible directory:
   ```bash
   cd ../ansible
   ```

2. Set your server IP in `inventory.ini`:
   ```ini
   [devbox]
   devbox-host ansible_host=YOUR_SERVER_IP ansible_user=root
   ```

3. Execute the playbook. Four variables have no usable default and should always be set (drop `qm_host` to skip the qm stack entirely):
   ```bash
   ansible-playbook -i inventory.ini playbook.yml \
     -e devbox_user=yourname \
     -e acme_email=you@example.com \
     -e portainer_host=port.yourdomain.com \
     -e qm_host=qm.yourdomain.com
   ```
   | Variable | Default | Notes |
   |---|---|---|
   | `devbox_user` | `devbox` | Login user; created by the playbook and added to the `docker` group. |
   | `acme_email` | `admin@example.com` | Let's Encrypt expiry notices. Use a real address. |
   | `portainer_host` | `portainer.localhost` | Hostname Traefik routes Portainer on. Point DNS at the box first. |
   | `acme_caserver` | production Let's Encrypt | Set to `https://acme-staging-v02.api.letsencrypt.org/directory` while iterating: production only issues 5 certificates per week for the same hostname, and rebuilding a box burns one each time. |
   | `qm_host` | *(empty)* | Hostname Traefik routes the qm portal on, e.g. `qm.dev.example.com`. **Empty means the whole `qm_stack` role is skipped.** Point DNS at the box first. |
   | `qm_org` | `devbox` | qm org slug. Becomes `orgId`, and prefixes every container, network and volume (`qm-devbox-portal`, ...). |

   Everything else the qm stack takes is documented in [`ansible/roles/qm_stack/defaults/main.yml`](ansible/roles/qm_stack/defaults/main.yml) — see [the qm section](#-qm-application-stack) for the ones that matter.

4. **Optional — your own dotfiles.** All three repo clones are off by default and their tasks skip when unset. Point them at *your* repos; the `korjavin/*` values below are only examples, and running a third party's dotfiles as your shell config is exactly the supply-chain problem this repo tries to avoid:
   ```bash
   ansible-playbook -i inventory.ini playbook.yml \
     -e devbox_user=yourname -e acme_email=you@example.com \
     -e portainer_host=port.yourdomain.com \
     -e nvim_repo=https://github.com/korjavin/nvim-dotfiles.git \
     -e claude_skills_repo=https://github.com/korjavin/claude-common-skills.git \
     -e dotfiles_repo=https://github.com/korjavin/dotfiles.git
   ```

5. **On the first run only**, the playbook prints the generated Portainer basic-auth password. It is not recoverable afterwards — only the bcrypt hash is kept. Save it.

6. **Immediately after the first deploy, open Portainer and set the admin password.** Portainer's initial-admin setup is a race: whoever reaches it first owns a read-write `docker.sock`, i.e. root on the host.

7. The qm portal is then at `https://$qm_host`. Sign-in will not work until you supply a real email sender — see [the qm section](#-qm-application-stack).

> **Upgrading a box provisioned before the per-user toolchain landed:** the old root-installed copies in `/usr/bin` (`bd`, `beads`, `ralphex`, `revdiff`, and the apt `cloudflared`) are left alone — the playbook does not delete files it no longer owns. `/etc/profile.d/devbox-path.sh` prepends `~/.local/bin`, so login shells pick up the new copies and the old ones are shadowed. Remove them by hand if you want them gone. Note that `profile.d` applies to **login** shells only: a non-interactive `ssh host 'bd ...'` will not have `~/.local/bin` on PATH.

---

## 🐳 Core Docker Infrastructure Stack

The infrastructure decouples reverse proxy and container management away from any legacy application folders into `/opt/infra`:

* **Traefik v3** handles incoming HTTP (80) / HTTPS (443) traffic, issuing automatic Let's Encrypt SSL certificates.
* **Portainer CE** provides a web UI at `$PORTAINER_HOST` for managing Docker stacks and webhooks, behind Traefik basic auth.
* **docker-socket-proxy** holds the read-only docker socket and exposes only the container-list endpoint to Traefik. Not published, not routed, unreachable from outside the compose project.
* **stash** is bound to `127.0.0.1:8080` only and is *not* routed through Traefik. `bin/kv` reaches it over loopback from the host.
* **`traefik_proxy` Network**: External bridge network used by all application stacks to route domains through Traefik automatically.
* **Traefik file provider**: Traefik also watches `/dynamic` (bind-mounted from `$TRAEFIK_DYNAMIC_DIR`, default `/opt/infra/traefik-dynamic`). Label-based discovery only works for containers this repo creates; the qm containers are created by the qm CLI and carry no labels, so `roles/qm_stack` drops a router/service pair in there instead. Drop your own `*.yml` beside it for anything else in the same position.

### `/opt/infra/.env`

Ansible generates this file at mode `0600` (see [`ansible/roles/infra_stacks/templates/env.j2`](ansible/roles/infra_stacks/templates/env.j2)) and regenerates it on every run, preserving the two generated secrets. You only need the details below if you are writing it by hand — see [`stacks/core-infra/.env.example`](stacks/core-infra/.env.example).

The stack **refuses to start** without `ACME_EMAIL`, `PORTAINER_HOST`, `PORTAINER_BASIC_AUTH` and `STASH_SECRETS_KEY`.

```env
ACME_EMAIL=you@example.com
TRAEFIK_DYNAMIC_DIR=/opt/infra/traefik-dynamic
PORTAINER_HOST=port.yourdomain.com
# htpasswd -nbB admin 'your-password'  ->  then double EVERY "$":
#   admin:$2y$05$...  becomes  admin:$$2y$$05$$...
PORTAINER_BASIC_AUTH=
# openssl rand -hex 32
STASH_SECRETS_KEY=
```

A single un-doubled `$` in `PORTAINER_BASIC_AUTH` lets compose interpolate the bcrypt hash into garbage and basic auth silently stops matching.

> 💾 **Back up `/opt/infra/.env`.** It holds the only copy of `STASH_SECRETS_KEY`; lose it and every secret in stash is unrecoverable.

---

## 🤖 qm Application Stack

[qm](https://github.com/yc-software/qm) is a TypeScript multi-service agent harness. It has a first-class `docker` hosting target, so the role does not hand-roll a compose file — it drives qm's own CLI (`@yc-software/qm` on npm) and lets it create the containers.

**The role only runs if you set `qm_host`.** Everything below lives in [`ansible/roles/qm_stack/`](ansible/roles/qm_stack/).

### What the role does

1. **`qm init .`** in `~/qm-deploy` (as `devbox_user`, via `npm exec --package=@yc-software/qm@$qm_version`). Non-interactive, needs no network, and guarded by `creates:` because a second `qm init` exits 1. We keep it for `sandbox/` (the deployment layer `qm up` uploads to core), `package.json` and the `.codex/` deploy skill.
2. **Templates `qm.config.jsonc` over it** — the CLI's own docker scaffold is not usable as-is (see the landmines below).
3. **Templates `.env` at mode `0600`**, generating every required secret and *reading the previous values back out of the file first*, exactly like [`roles/infra_stacks`](ansible/roles/infra_stacks/templates/env.j2) does for `STASH_SECRETS_KEY`. **A re-run never rotates a secret**, and a real API key you paste in by hand survives.
4. **`qm up`** — pulls the digest-pinned images from the package's `manifest.json` and reconciles the stack. Re-run safe (it force-recreates everything; Postgres and its password are preserved).
5. **`docker network connect traefik_proxy qm-<org>-portal`**, then templates the Traefik file-provider route.
6. **Reconciles the org config that only lives in Postgres** — the admin grants and the harness picker. See [Admins and the harness picker](#admins-and-the-harness-picker).

### Ports

`qm up` publishes host ports at `basePort + offset`. **`basePort` is `18080`, not qm's default `8080`** — [`stacks/core-infra`](stacks/core-infra/docker-compose.yml) already binds `127.0.0.1:8080` for stash and qm's `core` would collide with it.

| Service | Container | Host port | Routed by Traefik? |
|---|---|---|---|
| core | `qm-<org>-core` | 18080 | no |
| portal | `qm-<org>-portal` | 18081 | **yes — `https://$qm_host`** |
| web-ui | `qm-<org>-web-ui` | 18082 | no (the portal proxies it) |
| admin | `qm-<org>-admin` | 18083 | no (the portal proxies it at `/admin/*`) |
| auth | `qm-<org>-auth` | *(none)* | no (the portal proxies it at `/idp/*`) — **broker mode only** |
| postgres | `qm-<org>-pg` | *(none)* | no |

The **portal is the only public front door**; it reverse-proxies web-ui and the auth broker. The host ports above are bound to `0.0.0.0` by the qm CLI with no option to change that — see the [threat model](#-threat-model--who-this-is-for).

Agent **sandboxes** (`qm-sbx-*`) publish a port too, and the role patches where. `SANDBOX_BACKEND=local` assumes core runs *on* a docker host: it shells out to `docker` and then dials the sandbox's agent port on `127.0.0.1`. Both assumptions are wrong once core is itself a container — hence three things in the role: core's `docker run` gains the host socket, a static docker client at `/opt/infra/docker-cli/docker` and `--group-add` for the socket's gid (computed per host, never hardcoded); core's `src/sandbox/local-sandbox.ts` is overlaid with a copy that publishes and dials the **docker0 gateway** instead of loopback (a host address every bridge network reaches, and one the public interface does not answer on); and the image sandboxes boot from is built on the host, because the pinned `sandbox-base` carries no exec daemon — its `CMD` is a sleep loop. The overlay is a bind-mount over the file in the pinned core image, the same mechanism the role uses for the claude-harness overlay, and `update-tools qm` re-applies all of it. Nothing here changes the trust boundary: a sandbox is a container on this host, started through a socket that is root-equivalent.

### Routing: why a file provider

qm's containers are created by `docker run` with no Traefik labels, so the docker provider will never see them. Traefik therefore also runs a **file provider** watching `/dynamic`, and the role writes `qm.yml` there routing ``Host(`$qm_host`)`` → `http://qm-<org>-portal:8080` with the same `$TRAEFIK_CERTRESOLVER` the label-based routers use. The container name only resolves because of the `docker network connect` in step 5 — and because `qm up` recreates containers, that connect runs on **every** playbook run (and in `update-tools qm`).

### Auth & email — read this before you expect sign-in to work

qm's `portal` needs an identity provider, and `qm_auth_mode` picks which one. Neither is free:

* **`broker`** (default): qm's built-in email one-time-link service, the `auth` container. It needs a working email sender — `RESEND_API_KEY`, or `SMTP_HOST`/`SMTP_USERNAME`/`SMTP_PASSWORD` with `qm_email_transport: smtp`.
* **`oidc`**: no `auth` container; the portal is a plain OIDC client of an external provider, and you supply the endpoints, a client id/secret and an allow-list. See [External OIDC](#external-oidc-qm_auth_modeoidc).

`qm up` **refuses to start** with an empty `RESEND_API_KEY`, so if you do not pass `qm_resend_api_key` the role generates a random placeholder, prints a warning, and the stack boots anyway — the portal answers and TLS works, but **no sign-in email is ever delivered**. Same deal for `qm_anthropic_api_key`. Pass the real values and re-run to fix both:

```bash
ansible-playbook -i inventory.ini playbook.yml \
  -e qm_host=qm.yourdomain.com \
  -e qm_anthropic_api_key=sk-ant-... \
  -e qm_resend_api_key=re_... \
  -e qm_auth_allowed_email_domain=yourdomain.com \
  -e qm_admin_grants=you@yourdomain.com:org_admin
```

Who may sign in is not optional — the broker refuses to start without an allow-list, since otherwise anybody with an inbox could sign in. Set `qm_auth_allowed_email_domain`, or leave it and let `qm_auth_allowed_emails` default to your `acme_email`.

### External OIDC (`qm_auth_mode=oidc`)

`qm_auth_mode: oidc` drops `auth` from `qm_services` and configures the portal as a generic OIDC client instead. That is qm's own supported shape for an external identity provider — it is *only* reachable by removing the broker, because the config validator rejects every `env.portal.OIDC_*` key while `auth` is in `services` ("derived from the built-in auth broker"). The role therefore templates the two blocks mutually exclusively.

```bash
ansible-playbook -i inventory.ini playbook.yml \
  -e qm_host=qm.yourdomain.com \
  -e qm_auth_mode=oidc \
  -e qm_oidc_issuer=https://id.yourdomain.com \
  -e qm_oidc_auth_endpoint=https://id.yourdomain.com/authorize \
  -e qm_oidc_token_endpoint=https://id.yourdomain.com/api/oidc/token \
  -e qm_oidc_userinfo_endpoint=https://id.yourdomain.com/api/oidc/userinfo \
  -e qm_oidc_jwks_uri=https://id.yourdomain.com/.well-known/jwks.json \
  -e qm_oidc_client_id=... -e qm_oidc_client_secret=... \
  -e qm_oidc_allowed_email_domain=yourdomain.com   # or _allowed_emails / _expected_team_id
```

(The endpoint paths above are [pocket-id](https://github.com/pocket-id/pocket-id)'s; read your provider's `/.well-known/openid-configuration` for its own. The `qm_oidc_*` variables are documented in [`defaults/main.yml`](ansible/roles/qm_stack/defaults/main.yml).)

Four things bite:

* **The redirect URI is not configurable.** The portal derives it from `publicUrl` as `https://$qm_host/auth/callback`; register exactly that with the provider. PKCE (`S256`) is always added by the portal on top, and `OIDC_CLIENT_SECRET` is required even so — the portal refuses to start in production without it.
* **A portal-side trust boundary is mandatory, and there is no "the provider decides everything" setting.** Both `qm up` and the portal's own boot check reject a production deployment with none of `OIDC_ALLOWED_EMAIL_DOMAIN`, `OIDC_ALLOWED_EMAILS` and `PORTAL_EXPECTED_TEAM_ID`; the role asserts the same thing before it touches the host. Pick one:
  * `qm_oidc_allowed_email_domain` — one domain, any local part. The provider decides who inside it. Only one domain is supported.
  * `qm_oidc_allowed_emails` — exact addresses. **Not** defaulted to the broker's list: an address the provider asserts but this list omits fails the login with *"account is not on the permitted email list"*, which reads like an outage rather than a policy.
  * `qm_oidc_expected_team_id` — matched against the ID token's `https://slack.com/team_id` claim. This is the only way to hand the gate entirely to the provider for arbitrary addresses: assert that claim (pocket-id calls them custom claims) for everyone it lets through, and put the same value here.
* **Identity is the email claim.** qm keys accounts (and therefore admin grants) by the verified sign-in email, so an existing account survives the switch only if the provider asserts the same address. Keep `qm_oidc_principal_claim: email` for that reason.
* **The client id and secret live in `.env`, not `qm.config.jsonc`** — unlike `CLAUDE_CODE_OAUTH_TOKEN` both *are* names qm's docker backend forwards to the portal. That is also what carries them through a round trip via broker mode; the endpoints are ordinary variables and have to be passed on every `oidc` run (the role asserts that before it touches anything).

**The switch is reversible in both directions and rotates nothing.** Re-running with `qm_auth_mode=broker` brings the `auth` container, the `docker.js` patch and the email env back; re-running with `oidc` returns. While `oidc` is on, the broker's `AUTH_SIGNING_JWK`, `AUTH_TOKEN_SECRET`, `AUTH_CLIENT_SECRET` and `RESEND_API_KEY` stay in `.env` **commented out** — qm skips comment lines, so they are neither forwarded to a container nor reported as unknown keys, while the role reads them back through the same `#?` prefix on the next run. The client id and secret are parked the same way while broker mode is on. Nothing is regenerated by a mode switch, so no session, sign-in link, connector credential or capability token is invalidated.

### Admins and the harness picker

Two things the deployment needs are **not** in any file, env var or CLI flag: who is an org admin, and which agent harnesses the web chat may offer. They are rows in qm's Postgres, and the only writer is core's admin API. The role reconciles both with [`files/qm-admin-bootstrap.mjs`](ansible/roles/qm_stack/files/qm-admin-bootstrap.mjs) after `qm up`.

**Admins.** `qm_admin_grants` (format `someone@example.com:org_admin,other@example.com:org_admin`) is rendered into `env.core.ADMIN_GRANTS`. Core seeds the `admin_grants` table from it — but **only while that table is empty**. Change it later and nothing happens: the box has already booted, the seed is inert, and the newly listed person quietly gets nothing. The role closes that gap by granting any listed principal that is missing one, acting as a listed principal that already has one. Bootstrapping from *zero* admins is impossible by design; if none of them is an admin the role prints a warning and moves on (approve from the admin UI, or revoke every grant and re-run to let the seed fire again).

**Why `admin` is in `qm_services`.** The portal mounts `/admin` and decides whether to show it by calling `ADMIN_UPSTREAM/api/whoami`. The docker backend only sets `ADMIN_UPSTREAM` when `admin` is in `services`; without it the portal falls back to `http://localhost:8090`, the probe fails, and every admin gets **"Admin is temporarily unavailable"** — deliberately a *different* page from "you don't have admin access", so it reads like an outage rather than a missing container. It costs one container and host port 18083.

**Harnesses.** qm ships four: `pi` (the default, `env.core.HARNESS`), plus `claude`, `codex` and `opencode`. **The CLIs are already in the `core` image** — the harness adapters spawn them as child processes of core, and `ghcr.io/yc-software/qm/core` bundles `@anthropic-ai/claude-agent-sdk` (which vendors the `claude` binary), `@openai/codex` and `opencode-ai` in `/app/node_modules`. Nothing needs building or pulling. What is missing is consent: `approved_harness_configs` defaults to `[HARNESS]`, so the picker lists `pi` alone. `qm_approved_harnesses` sets it.

Approving a harness does not pay for it. Model lists are filtered by which provider keys core has:

| Harness | Needs | Without it |
|---|---|---|
| `pi`, `claude`, `opencode` | `qm_anthropic_api_key` | no models |
| `codex` | `qm_openai_api_key` | approved, but the picker offers **zero** models |

`qm_openai_api_key` is deliberately **never** generated as a placeholder the way `ANTHROPIC_API_KEY` is — qm advertises a harness's models based on whether the key is *present*, so a random placeholder would offer models that 401 on every turn. Unset means the line is omitted from `.env` entirely. `qm_claude_code_oauth_token` (optional, lets the claude harness bill an Anthropic subscription instead of the API key) rides in `env.core` rather than `.env`, because qm's docker backend only forwards `.env` names it knows as secrets and that is not one of them — which is also why `qm.config.jsonc` is written `0640`.

None of this needs a counterpart in `bin/update-tools`: unlike the `docker.js` patch, it is durable state in Postgres, so `qm up` and an npm reinstall cannot undo it.

### Landmines the role works around

* **`core` will not boot without `SANDBOX_BACKEND`.** It has no default outside dev mode and the container exits with `SANDBOX_BACKEND must be set explicitly in production`. The role sets it from `qm_sandbox_backend` (default `local`) in `env.core`.
* **The portal rejects the docker backend's own auth wiring (upstream bug).** qm hardcodes the broker upstream as `http://auth:8080`, but the portal image refuses to boot unless `AUTH_BROKER_UPSTREAM` is lexically private (`localhost`, `*.internal`, `*.local`, `*.flycast`, RFC1918) — so `qm up` dies with `portal refusing to start`. Upstream never hits it: the CLI's own docker scaffold ships neither portal nor auth, and `env.portal` overrides are rejected at config-parse time. The role therefore **installs the CLI into `~/qm-deploy` and rewrites that one string** to `qm_auth_alias` (default `auth.internal`), then attaches the auth container to `traefik_proxy` under that alias so the name resolves. `update-tools qm` re-applies both. Both steps are broker-mode only — `qm_auth_mode=oidc` has no broker to reach. Drop it once upstream fixes the backend.
* **A freshly scaffolded qm directory cannot `qm up`.** The docker target *requires* `sandbox.app`, and `qm up` then throws unless `sandbox.image` is pinned by digest. The supported fix is `qm sandbox publish`, which needs `docker buildx` plus a push-authorised registry (or `flyctl`). The role instead pins `qm_sandbox_image` to the `sandbox-base` digest the published package already ships. That satisfies the check and boots core; **agents cannot actually spawn sandboxes with it** — run `qm sandbox publish` and re-run the playbook to get that.
* **`qm doctor` is not run.** On the docker target it insists on `flyctl` with a logged-in Fly account, and additionally makes live calls to Anthropic, Resend and Fly. `qm up` does not run it either, and does its own required-secret checks.
* **The CLI's docker scaffold ships `services: ["core", "web-ui"]`** — no portal, so nothing to route. The role sets `core, web-ui, admin, portal, auth`; `admin` is not optional either, see [above](#admins-and-the-harness-picker).
* **`ADMIN_GRANTS` is a first-boot seed, not a setting.** Editing it on a running deployment grants nobody. The role reconciles the difference over the admin API.
* **Only names qm recognises as secrets may appear in `.env`.** Anything else is silently dropped and never reaches a container; non-secret settings go in `env.<service>` in `qm.config.jsonc`.
* **`AUTH_SIGNING_JWK` is required but `qm init` does not generate it** (it only mints the `openssl rand -hex 32` kind). The role mints the P-256 JWK itself with the CLI's own command.
* **Node 24.** `@yc-software/qm` declares `engines.node: ">=24.0.0"` and hard-fails below it, which is why `node_major` is 24 and not 22.

### Updating qm

The image digests are pinned *inside* the npm package, so there is no image tag to bump — re-resolving the package and re-running `qm up` **is** the update:

```bash
update-tools qm          # re-resolves @yc-software/qm, `qm up`, re-attaches to traefik_proxy
```

or just re-run the playbook. Pin a version with `qm_version` (Ansible) / `QM_VERSION` (update-tools) to freeze a deployment.

> 💾 **Back up `~/qm-deploy/.env`.** It holds the only copy of `AUTH_SIGNING_JWK` and the signing secrets. The Postgres password is kept separately in `~/.config/qm/deployments/<org>/state.json` — **also durable state**: if the `qm-<org>-pgdata` volume survives but that file does not, `qm up` hard-fails rather than guessing.

---

## 🔐 Secret & Config Storage (local stash)

Deployment inputs live in the **local stash** (`kv`, the loopback-only secret store from
[Included Tooling](#-included-tooling--utilities)) on the operator's machine — never in this
repo, never in committed defaults. On a re-provision or config change, values are read out of
stash into the playbook's extra-vars at run time. The keys this deployment uses:

| stash key | feeds | purpose |
|---|---|---|
| `secrets/hcloud-token` | Terraform | Hetzner API token |
| `secrets/cf-dns-token` | CI / DNS scripts | Cloudflare DNS-edit token |
| `secrets/devbox-base-domain` | hostnames | Base domain the devbox hosts live under |
| `secrets/acme-email` | `acme_email` | Let's Encrypt account + broker-mode sign-in default |
| `secrets/qm-allowed-emails` | `qm_auth_allowed_emails` | Broker mode only: comma-separated sign-in allowlist |
| `secrets/qm-admin-grants` | `qm_admin_grants` | `email:org_admin[,...]` seed for the first qm admins |
| `secrets/qm-oidc-client-id` | `qm_oidc_client_id` | OIDC mode: client id registered at the IdP |
| `secrets/qm-oidc-client-secret` | `qm_oidc_client_secret` | OIDC mode: client secret |
| `secrets/qm-oidc-team-id` | `qm_oidc_expected_team_id` | OIDC mode: required value of the ID-token claim `https://slack.com/team_id` (IdP-side gate, no qm email rules) |
| `secrets/qm-devbox-portainer` | — | Generated Portainer basic-auth login (saved at first provision; not recoverable later) |
| `secrets/claude-code-oauth-token` | `qm_claude_code_oauth_token` | Optional: `claude setup-token` output so the claude harness bills a subscription |
| `secrets/qm-openai-api-key` | `qm_openai_api_key` | Optional: enables models in the codex harness |
| `smtp/host` `smtp/port` `smtp/username` `smtp/password` `smtp/from` `smtp/from-name` | `qm_smtp_*`, `qm_auth_email_from` | Broker mode: SMTP relay for sign-in emails (STARTTLS required) |

GitHub Actions (e2e) keeps its own copies as repo **secrets**: `HCLOUD_TOKEN`,
`CLOUDFLARE_API_TOKEN`, `ACME_EMAIL` (secret, so it is masked in public logs), plus the
non-sensitive `DEVBOX_BASE_DOMAIN` variable.

## 📄 License
[MIT](LICENSE) © 2026 Ivan Korzhavin. Provided as-is — see the [threat model](#-threat-model--who-this-is-for) before running it.
