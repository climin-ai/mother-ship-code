# HOSTING.md — Free & Trial VPS Hosting Guide

* **Product:** Mothership Code (`https://github.com/climin-ai/mother-ship-code`)
* **Target Runtime:** Linux VPS (Ubuntu 24.04 / Debian 12) + Docker Compose + Caddy 2 Auto-HTTPS
* **Minimum Specs:** 2 vCPU, 4 GB RAM, 20+ GB SSD, open ports `80` and `443`

> **Why not Vercel, Netlify, or Render Free Tier?**
> Mothership Code clones GitHub repos onto persistent SSD (`/workspaces`), embeds SQLite (`/app/data/mothership.db`), and can run the repository's own toolchain through a shell when an operator explicitly enables it (disabled on the deployed Buildathon instance). Serverless and sleeping PaaS free tiers block arbitrary Docker/shell execution or wipe disk state on sleep.

---

## 1. Free & Trial Hosting Comparison ($0 Cost)

| Option | Free Offer | Auto-Charge Risk? | Best For |
| :--- | :--- | :--- | :--- |
| **1. Google Cloud (GCP)** | **$300 credit for 90 days** (new accounts) | **No** — freezes unless you manually upgrade | **Top Pick for Buildathon:** Fast setup, zero billing surprise, covers Dec 14–20 + judging. |
| **2. Oracle Cloud (OCI)** | **Always Free** ARM VM (up to 4 OCPU / 24 GB RAM) + $300 (30-day) credit | **No** — stays on Always Free unless you upgrade | **Best Forever-Free VPS:** Keep `mothership.zvirox.in` online long-term at $0/mo. |
| **3. DigitalOcean** | **$200 credit for 60 days** (new accounts via promo/referral) | **Yes** — bills after 60 days if Droplet isn't destroyed | **Fastest Docker Setup:** 1-click Docker Droplet in 60 seconds. |

---

## 2. Universal Deployment Steps (Used on Any VPS)

Once your Linux VM is created and you are SSH'd in, run these exact steps:

### Step A: Point Your Domain DNS
In your DNS provider (e.g., Cloudflare, Namecheap, Hostinger), add an **A Record**:
* **Host:** `mothership` (for `mothership.zvirox.in`)
* **Value:** `<YOUR_VPS_PUBLIC_IPV4>`
* **Proxy / TTL:** DNS Only (gray cloud if using Cloudflare so Caddy can issue Let's Encrypt SSL directly)

### Step B: Install Docker & Git on the VPS
```bash
sudo apt-get update && sudo apt-get install -y git curl ca-certificates
curl -fsSL https://get.docker.com | sudo sh
sudo usermod -aG docker $USER
newgrp docker
```

### Step C: Clone, Configure `.env`, and Launch
```bash
git clone https://github.com/climin-ai/mother-ship-code.git
cd mother-ship-code
cp .env.example .env
```

Generate strong secrets and edit `.env`:
```bash
# Generate 32-byte hex keys for encryption and JWT signing
openssl rand -hex 32
openssl rand -hex 32

nano .env
```

Set the four required VPS values in `.env`. Keep `RUN_COMMAND_ENABLED=false` on the VPS: the agent shares the application's user, so shell execution is withheld until Phase C2. Enable it only on an isolated development or test host, where the server accepts `true`.

Set the four required VPS values in `.env`. The five overrides below are optional and follow `ARCHITECTURE.md` §5.2.
```bash
MOTHERSHIP_DOMAIN=mothership.zvirox.in
MOTHERSHIP_ADMIN_PASSWORD=your-strong-admin-password
MOTHERSHIP_ENCRYPTION_KEY=<first-64-char-hex-output>
MOTHERSHIP_JWT_SECRET=<second-64-char-hex-output>

# D2.1 — required on the deployed instance until Phase C2 isolates commands.
RUN_COMMAND_ENABLED=false

# Optional defaults
PORT=3000
DATA_DIR=/app/data
WORKSPACES_DIR=/workspaces
DEFAULT_PROVIDER_URL=https://api.fireworks.ai/inference/v1
DEFAULT_MODEL=accounts/fireworks/models/deepseek-v3p1
```

Start the stack (Caddy + Mothership app):
```bash
docker compose up -d --build
docker compose logs -f caddy mothership
```

Open `https://mothership.zvirox.in` in an incognito browser to verify Auto-HTTPS and the `/login` screen.

---

## 3. Provider-Specific Setup Guides

### Option 1: Google Cloud (GCP) Free Trial *(Recommended)*
1. Go to [cloud.google.com/free](https://cloud.google.com/free) and activate the **$300 / 90-day Free Trial** (no auto-charge when credits end).
2. Navigate to **Compute Engine → VM instances → Create Instance**:
   * **Machine type:** `e2-standard-2` (2 vCPU, 8 GB RAM) or `e2-medium` (2 vCPU, 4 GB RAM).
   * **Boot disk:** Ubuntu 24.04 LTS, **30 GB Balanced Persistent Disk**.
   * **Firewall:** Check **Allow HTTP traffic** and **Allow HTTPS traffic**.
3. Click **Create**, copy the **External IP**, and point your DNS `A` record to it.
4. Click **SSH** in the GCP Console and run **Section 2 (Steps B & C)** above.

---

### Option 2: Oracle Cloud (OCI) Always Free *(Best Long-Term $0 VPS)*
1. Sign up at [oracle.com/cloud/free](https://www.oracle.com/cloud/free/).
2. Go to **Compute → Instances → Create Instance**:
   * **Image:** Ubuntu 24.04 (Canonical).
   * **Shape:** `VM.Standard.A1.Flex` (Ampere ARM — Always Free up to 4 OCPU / 24 GB RAM; 2 OCPU / 12 GB RAM is plenty).
   * **Networking:** Ensure **Assign a public IPv4 address** is enabled.
   * **SSH Keys:** Download or paste your public key.
3. **Open Ports 80 & 443 in OCI Security List:**
   * Go to **Virtual Cloud Networks → Default VCN → Public Subnet → Default Security List → Add Ingress Rules**.
   * Add two TCP rules: Source CIDR `0.0.0.0/0`, Destination Port `80` and `443`.
4. **Open Ports in Ubuntu `iptables` (OCI-specific):**
   ```bash
   sudo iptables -I INPUT 6 -m state --state NEW -p tcp --dport 80 -j ACCEPT
   sudo iptables -I INPUT 6 -m state --state NEW -p tcp --dport 443 -j ACCEPT
   sudo netfilter-persistent save
   ```
5. Point your DNS `A` record to the OCI public IP and run **Section 2 (Steps B & C)**.

---

### Option 3: DigitalOcean ($200 / 60-Day Credit)
1. Sign up with a $200 / 60-day new-user credit link.
2. Click **Create → Droplets**:
   * **Image:** Marketplace → **Docker on Ubuntu 24.04** (Docker & Compose preinstalled).
   * **Size:** Basic Regular — **4 GB RAM / 2 vCPU** ($24/mo, covered by credit).
   * **Authentication:** Add your SSH key.
3. Open ports `80` and `443` if UFW is enabled:
   ```bash
   sudo ufw allow 80,443/tcp
   ```
4. Point your DNS `A` record to the Droplet IP and run **Section 2 (Step C)**.
5. **Important:** Set a calendar reminder to **Destroy the Droplet** before Day 60 so you are never billed.

---

---

## 4. Post-Buildathon Teardown Checklist (Stay at $0)

* **GCP:** Stop or delete the VM instance in Compute Engine once judging wraps up (or leave it until the 90-day trial expires—GCP will not auto-charge).
* **DigitalOcean:** Destroy the Droplet **and** delete any attached volumes before Day 60.
* **Oracle Cloud:** Stay strictly within Always Free limits (`VM.Standard.A1.Flex` ≤ 4 OCPU / 24 GB RAM, ≤ 200 GB boot volume) and do not upgrade to Pay-As-You-Go.
* **Secrets:** Revoke any temporary judge-demo GitHub PATs or API keys after the Buildathon concludes.
