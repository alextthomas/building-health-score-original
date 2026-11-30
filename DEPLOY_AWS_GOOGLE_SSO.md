# Deploying Building Health Score to AWS with Google SSO

This guide puts the app on AWS behind a **Google sign-in** (Google Workspace / Gmail accounts) with HTTPS on your own domain. It keeps the current architecture: FastAPI plus Ollama on the same machine, with Ollama never exposed. The only new piece in front of it is an AWS load balancer that handles the Google login.

```
 User's browser
      │  https://bhs.example.com
      ▼
 Route 53 ──► Application Load Balancer (public subnets, ACM certificate)
               │  Listener rule 1: authenticate-oidc  ──►  Google (accounts.google.com)
               │  Listener rule 2: forward
               ▼  adds signed header  x-amzn-oidc-data  (who the user is)
 EC2 GPU instance (private subnet, no public IP)
   ├─ FastAPI app  :8000   ← only reachable from the ALB security group
   │    └─ verifies x-amzn-oidc-data, checks email domain
   ├─ Ollama       127.0.0.1:11434 (never exposed)
   └─ EBS volume: data/ (packages, cached results, model)
      │ outbound via NAT gateway → Census, FEMA, FBI CDE, OSM, Ollama model downloads
```

**Why this design:** the ALB's built-in OIDC action does the entire Google OAuth flow, so the app needs no login pages, sessions or OAuth library. The app only verifies one signed header. An unauthenticated request never reaches the instance.

---

## 0. Before you start

| You need | Notes |
|---|---|
| An AWS account with admin access | Use IAM Identity Center or an admin role. Don't use root. |
| A domain you control | Ideally hosted in Route 53. Any DNS provider works if you can add CNAME records. |
| A Google Cloud project | If you want to restrict access to your organisation, use a project inside your Google Workspace org. |
| **A GPU vCPU quota** | New AWS accounts have **0** vCPUs for *Running On-Demand G and VT instances*. Request at least 4 (g5/g6e .xlarge) in **Service Quotas** on day 1, because approval can take a day or more. |
| AWS CLI v2 configured | `aws sts get-caller-identity` should work. |

Pick one region and use it everywhere (examples use `us-east-1`).

---

## 1. Create the Google OAuth client

1. In the **Google Cloud Console**, open **APIs & Services → OAuth consent screen** (now labelled *Google Auth Platform → Branding / Audience*).
   - **User type: Internal**, if you have Google Workspace. Only accounts in your Workspace org can then sign in, which is the strongest and simplest restriction.
   - Use **External** only if you need personal Gmail users. You must then restrict users in the app (step 7). While the app is in *Testing* status, only listed test users can sign in.
   - Scopes: `openid`, `email`, `profile`. These are non-sensitive, so no Google verification is needed.
2. Open **Credentials → Create credentials → OAuth client ID → Web application**.
   - **Authorized redirect URI:** `https://bhs.example.com/oauth2/idpresponse` (your real hostname, with this exact path, which the ALB serves itself).
   - You can leave *Authorized JavaScript origins* empty.
3. Copy the **Client ID** and **Client secret**.

Google's OIDC endpoints, used in step 6:

| Field | Value |
|---|---|
| Issuer | `https://accounts.google.com` |
| Authorization endpoint | `https://accounts.google.com/o/oauth2/v2/auth` |
| Token endpoint | `https://oauth2.googleapis.com/token` |
| User info endpoint | `https://openidconnect.googleapis.com/v1/userinfo` |

---

## 2. Network (VPC)

In the VPC console, choose **Create VPC → "VPC and more"**:
- 2 Availability Zones (the ALB requires two)
- 2 public subnets and 2 private subnets
- **NAT gateway: In 1 AZ.** The instance needs outbound internet for the public-data APIs and model downloads.
- VPC endpoints: S3 gateway (free)

> **Cheaper PoC variant:** skip the NAT gateway (about $33/month plus data) and put the instance in a **public** subnet with a public IP. The security group in step 3 still blocks every inbound connection except from the ALB. This is less defence-in-depth but fine for a demo.

---

## 3. Security groups

| Name | Inbound | Outbound |
|---|---|---|
| `bhs-alb-sg` | TCP 443 and 80 from `0.0.0.0/0` | **TCP 443 to `0.0.0.0/0`** (the ALB must reach Google's token/userinfo endpoints; without this, logins fail with HTTP 500) and TCP 8000 to `bhs-app-sg` |
| `bhs-app-sg` | TCP 8000 **from `bhs-alb-sg` only** | All (default) |

No SSH rule is needed. Use **SSM Session Manager** to get a shell (step 4).

The "from `bhs-alb-sg` only" rule is critical. The app trusts the `x-amzn-oidc-data` header only because nothing except the ALB can reach port 8000. The signature check in step 7 is the second layer.

---

## 4. The EC2 GPU instance

### Instance size

| Instance | GPU | Use with | Approx. on-demand (us-east-1) |
|---|---|---|---|
| `g6e.xlarge` | L40S, 48 GB | `qwen2.5:32b` and `qwen2.5vl:7b` loaded together (recommended) | ~$1.9/hr |
| `g5.xlarge` | A10G, 24 GB | Set `BHS_TEXT_MODEL=qwen2.5:14b`. The 32b model only just fits and swaps with the vision model. | ~$1.0/hr |

Check current prices before you commit. **Stop the instance when you're not demoing**: you pay only for EBS while it's stopped.

### Launch settings
- **AMI:** *Deep Learning Base OSS Nvidia Driver GPU AMI (Ubuntu 22.04 or 24.04)*. The NVIDIA drivers are preinstalled.
- **Subnet:** private. No public IP.
- **Security group:** `bhs-app-sg`.
- **Storage:** 150 GB gp3 (models take about 27 GB, plus the OS, the app and data).
- **IAM instance profile:** a role with
  - `AmazonSSMManagedInstanceCore` (Session Manager shell)
  - `ssm:GetParameter` on `arn:aws:ssm:<region>:<acct>:parameter/bhs/*` (secrets)
  - `s3:GetObject` on your deployment bucket (code upload)
- **Metadata:** IMDSv2 required (the default on new launches).

### Install

Open a shell with **Systems Manager → Session Manager → Start session**, then run:

```bash
sudo -iu ubuntu
nvidia-smi                                   # confirm the GPU is visible

# Ollama (installs a systemd service bound to 127.0.0.1:11434 by default, so keep it that way)
curl -fsSL https://ollama.com/install.sh | sh
ollama pull qwen2.5:32b
ollama pull qwen2.5vl:7b
ollama pull nomic-embed-text

# uv (Python manager) + Node (only needed to build the frontend)
curl -LsSf https://astral.sh/uv/install.sh | sh && source ~/.bashrc
sudo apt-get update && sudo apt-get install -y nodejs npm unzip
```

### Get the code onto the instance

The project isn't a git repo yet, so ship a zip through S3. On your PC, in PowerShell:

```powershell
# from the folder that contains building-health-score-original
Compress-Archive -Path building-health-score-original\* -DestinationPath bhs.zip `
  -CompressionLevel Optimal   # exclude .venv / node_modules / __pycache__ first, or copy without them
aws s3 cp bhs.zip s3://<your-deploy-bucket>/bhs.zip
```

Then on the instance:

```bash
aws s3 cp s3://<your-deploy-bucket>/bhs.zip . && mkdir -p ~/bhs && unzip -o bhs.zip -d ~/bhs && cd ~/bhs
uv sync
(cd frontend && npm ci && npm run build)       # outputs to web_dist/
uv run pytest -q                               # should be all green
```

If you don't ship the `data/` folder, regenerate it: `uv run python -m data_gen.portfolio && uv run python -m training.train && uv run python -m data_gen.packages`, then `uv run python -m app.pipeline` to pre-run the analyses.

### Secrets in SSM Parameter Store

```bash
aws ssm put-parameter --name /bhs/FBI_API_KEY --type SecureString --value '<key from api.data.gov>'
```

The crime reader works **without** a key: it falls back to the FBI CDE website backend. A free key from <https://api.data.gov/signup/> makes the official API the primary source. `DEMO_KEY` is capped at about 10 requests per hour, which is why crime lookups used to fail.

### Run it as a service

`/etc/systemd/system/bhs.service`:

```ini
[Unit]
Description=Building Health Score
After=network-online.target ollama.service
Wants=ollama.service

[Service]
User=ubuntu
WorkingDirectory=/home/ubuntu/bhs
Environment=BHS_HOST=0.0.0.0
Environment=BHS_PORT=8000
# Google SSO replaces the shared passphrase:
Environment=BHS_PASSPHRASE=
Environment=BHS_SSO=1
Environment=AWS_REGION=us-east-1
Environment=BHS_ALB_ARN=arn:aws:elasticloadbalancing:us-east-1:<acct>:loadbalancer/app/bhs-alb/<id>
Environment=BHS_ALLOWED_DOMAINS=example.com
# Environment=BHS_ALLOWED_EMAILS=someone@gmail.com,other@gmail.com
ExecStartPre=/bin/bash -c 'echo "FBI_API_KEY=$(aws ssm get-parameter --name /bhs/FBI_API_KEY --with-decryption --query Parameter.Value --output text)" > /run/bhs.env'
EnvironmentFile=-/run/bhs.env
ExecStart=/home/ubuntu/.local/bin/uv run python -m app.main
Restart=on-failure

[Install]
WantedBy=multi-user.target
```

```bash
sudo systemctl daemon-reload && sudo systemctl enable --now bhs
curl -s localhost:8000/healthz          # {"ok":true} once step 7 is done
```

Fill in `BHS_ALB_ARN` after step 6 creates the load balancer, then `sudo systemctl restart bhs`.

---

## 5. HTTPS certificate and DNS

1. In **ACM** (same region as the ALB), request a public certificate for `bhs.example.com` with **DNS validation**. If the domain is in Route 53, click *Create records in Route 53*.
2. After step 6, in **Route 53**, create an **A record (Alias)** for `bhs.example.com` pointing to the ALB. With another DNS provider, use a CNAME to the ALB's DNS name.

---

## 6. Application Load Balancer with Google authentication

### Target group
- Type: **Instance**, protocol HTTP, port **8000**. Register the instance.
- Health check path: **`/healthz`**. ALB health checks bypass authentication and go straight to the target.

### Load balancer
- Internet-facing, both **public** subnets, security group `bhs-alb-sg`.
- **Attributes → Idle timeout: 900 seconds.** The analysis endpoints stream progress over Server-Sent Events, and a long LLM step can go more than 60 s without sending anything. With the default of 60 s, the ALB cuts the stream mid-analysis.

### Listeners
- **HTTP :80:** redirect to HTTPS :443.
- **HTTPS :443:** use the ACM certificate and policy `ELBSecurityPolicy-TLS13-1-2-2021-06`. Set the default actions to **authenticate, then forward**.

Console: *Listener → Edit rules → Default action → Add action "Authenticate" → OIDC*, enter the Google values from step 1, then add *Forward to* the target group.

CLI equivalent:

```bash
aws elbv2 create-listener --load-balancer-arn "$ALB_ARN" --protocol HTTPS --port 443 \
  --certificates CertificateArn="$CERT_ARN" --ssl-policy ELBSecurityPolicy-TLS13-1-2-2021-06 \
  --default-actions '[
    {"Type":"authenticate-oidc","Order":1,"AuthenticateOidcConfig":{
       "Issuer":"https://accounts.google.com",
       "AuthorizationEndpoint":"https://accounts.google.com/o/oauth2/v2/auth",
       "TokenEndpoint":"https://oauth2.googleapis.com/token",
       "UserInfoEndpoint":"https://openidconnect.googleapis.com/v1/userinfo",
       "ClientId":"<google-client-id>",
       "ClientSecret":"<google-client-secret>",
       "Scope":"openid email profile",
       "SessionCookieName":"AWSELBAuthSessionCookie",
       "SessionTimeout":43200,
       "OnUnauthenticatedRequest":"authenticate",
       "AuthenticationRequestExtraParams":{"hd":"example.com","prompt":"select_account"}}},
    {"Type":"forward","Order":2,"TargetGroupArn":"'"$TG_ARN"'"}
  ]'
```

- `SessionTimeout` of 43200 means users sign in again after 12 hours, which matches the old passphrase cookie.
- `"hd":"example.com"` only pre-selects the Workspace domain on Google's account chooser. **It is not a security control**: the app still has to check the domain (step 7).
- To leave the **client secret** out of shell history, enter it in the console instead, or read it from a file.

---

## 7. App change: trust only the ALB-signed identity

The ALB passes the signed-in user to the app in the `x-amzn-oidc-data` header. This is an ES256 JWT whose header names the signing ALB (`signer`). AWS requires you to **verify the signature and the `signer`** before trusting it. One quirk: ALB JWTs carry base64 `=` padding, which standard libraries reject, so strip it first.

1. Add the dependency:
   ```bash
   uv add "pyjwt[crypto]"
   ```

2. Create `app/sso.py`:
   ```python
   """Google SSO via AWS ALB authenticate-oidc. The ALB does the OAuth flow; we verify its signed header."""
   from __future__ import annotations

   import functools
   import os
   import re
   import time

   import httpx
   import jwt  # pyjwt[crypto]

   ENABLED = os.getenv("BHS_SSO") == "1"
   ALB_ARN = os.getenv("BHS_ALB_ARN", "")
   REGION = os.getenv("AWS_REGION", "us-east-1")
   DOMAINS = {d.strip().lower() for d in os.getenv("BHS_ALLOWED_DOMAINS", "").split(",") if d.strip()}
   EMAILS = {e.strip().lower() for e in os.getenv("BHS_ALLOWED_EMAILS", "").split(",") if e.strip()}
   OPEN_PATHS = {"/healthz"}
   _KID = re.compile(r"^[0-9a-fA-F-]{36}$")

   if ENABLED and not (ALB_ARN and (DOMAINS or EMAILS)):
       raise RuntimeError("BHS_SSO=1 needs BHS_ALB_ARN and BHS_ALLOWED_DOMAINS or BHS_ALLOWED_EMAILS")


   @functools.lru_cache(maxsize=32)
   def _public_key(kid: str) -> str:
       r = httpx.get(f"https://public-keys.auth.elb.{REGION}.amazonaws.com/{kid}", timeout=5)
       r.raise_for_status()
       return r.text


   def verify(token: str) -> dict:
       """Return the user's claims, or raise if the header is missing, forged, expired or not allowed."""
       if not token:
           raise PermissionError("no identity header")
       token = ".".join(part.rstrip("=") for part in token.split("."))  # ALB pads base64; JWT libs don't
       hdr = jwt.get_unverified_header(token)
       if hdr.get("signer") != ALB_ARN:
           raise PermissionError("token not signed by our load balancer")
       if not _KID.match(hdr.get("kid", "")):
           raise PermissionError("bad key id")
       claims = jwt.decode(token, _public_key(hdr["kid"]), algorithms=["ES256"])
       if int(hdr.get("exp", 0)) < time.time():  # ALB puts exp in the JWT *header*
           raise PermissionError("expired")
       email = str(claims.get("email", "")).lower()
       if not claims.get("email_verified", False):
           raise PermissionError("email not verified")
       domain_ok = email.rsplit("@", 1)[-1] in DOMAINS and (not claims.get("hd") or claims["hd"].lower() in DOMAINS)
       if not (domain_ok or email in EMAILS):
           raise PermissionError("account not allowed")
       return {"email": email, "name": claims.get("name", ""), "sub": claims.get("sub")}
   ```

3. In `app/main.py`, add the gate and a health route. **Both must come before the final `app.mount("/", StaticFiles(...))` line.**
   ```python
   from fastapi.responses import JSONResponse
   from app import sso

   @app.middleware("http")
   async def google_sso(request: Request, call_next):
       if sso.ENABLED and request.url.path not in sso.OPEN_PATHS:
           try:
               request.state.user = sso.verify(request.headers.get("x-amzn-oidc-data", ""))
           except Exception:  # noqa: BLE001 - any failure means "not authenticated"
               return JSONResponse({"detail": "not signed in"}, status_code=403)
       return await call_next(request)

   @app.get("/healthz")
   def healthz():
       return {"ok": True}

   @app.get("/api/me")
   def me(request: Request):
       return getattr(request.state, "user", None) or {}
   ```
   With `BHS_PASSPHRASE=` set to empty, the existing passphrase gate turns itself off (`auth_required: false`), so the frontend skips its passphrase screen.

4. **Sign-out (optional).** The ALB has no logout endpoint. To sign out, expire its cookies and send the user to Google:
   ```python
   from fastapi.responses import RedirectResponse

   @app.get("/logout")
   def logout():
       r = RedirectResponse("https://accounts.google.com/Logout")
       for i in range(4):  # ALB splits large sessions across -0, -1, ...
           r.delete_cookie(f"AWSELBAuthSessionCookie-{i}", path="/")
       return r
   ```

---

## 8. Verify

1. Open `https://bhs.example.com` in a private window. You should be redirected to Google, and after signing in you should see the app.
2. `https://bhs.example.com/api/me` should show your email.
3. Sign in with an account outside the allowed domain. With an *Internal* consent screen, Google refuses it; otherwise the app returns 403.
4. From inside the VPC (for example, another instance), run `curl http://<instance-private-ip>:8000/api/buildings`. It should time out (blocked by the security group). From the instance itself, with a forged header, it should return **403**.
5. Run a full property report and a condo analysis. The progress stream should reach "Report ready" without being cut off.
6. Check the crime section on a fresh address. It should show the reporting agency and per-100k rates.

---

## 9. Operating it

- **Backups:** add the instance's EBS volume to an **AWS Backup** daily plan (the `data/` folder holds results and caches).
- **Logs:** `journalctl -u bhs -f` on the box. For retention, install the CloudWatch agent and ship the journal. Turn on **ALB access logs** to S3 to get an audit trail of who called what.
- **Alarms:** a CloudWatch alarm on the target group's `UnHealthyHostCount > 0` and on ALB `HTTPCode_ELB_5XX_Count`.
- **Cost control:** set an **AWS Budget** with an email alert. Stop the instance outside demos (an EventBridge Scheduler rule can stop it nightly). The ALB costs about $20/month and the NAT gateway about $33/month even when the instance is idle.
- **Updates:** upload a new zip to S3, unzip it over `~/bhs`, run `uv sync && (cd frontend && npm run build)`, then `sudo systemctl restart bhs`.
- **Teardown:** delete the ALB, target group, NAT gateway (and release its Elastic IP), instance, EBS snapshots, VPC, ACM certificate and Route 53 record. Then delete the OAuth client in Google Cloud.

---

## 10. Troubleshooting

| Symptom | Cause / fix |
|---|---|
| HTTP **500** right after the Google login | The ALB can't reach Google's token endpoint. `bhs-alb-sg` needs **outbound 443 to 0.0.0.0/0**. |
| Google says `redirect_uri_mismatch` | The redirect URI must be exactly `https://<your-host>/oauth2/idpresponse`. Check the scheme and the host (the CNAME, not the ALB DNS name, if users use the CNAME). |
| HTTP **401** from the ALB after login | The user took more than 15 minutes on the Google screen (a fixed ALB limit). Reload the page. |
| App returns **403** for everyone | `BHS_ALB_ARN` doesn't match the ALB's ARN exactly, or the email domain isn't in `BHS_ALLOWED_DOMAINS`. Log the exception in the middleware temporarily to see which. |
| Target **unhealthy** | The service isn't running (`systemctl status bhs`), `/healthz` was added after the static mount, or `bhs-app-sg` doesn't allow 8000 from `bhs-alb-sg`. |
| Analysis progress stops partway through | The ALB idle timeout is still 60 s. Raise it to 900 s. |
| "Demo mode" pill shows | Ollama isn't running or the models aren't pulled: `systemctl status ollama`, `ollama list`. |
| Crime section says "rate limited" | Set `FBI_API_KEY` in SSM (step 4). The keyless fallback also needs outbound internet (NAT). |

---

## Alternative for later: serverless + Amazon Bedrock

If you don't want to run a GPU box, run the FastAPI app as a container on **ECS Fargate** behind the same ALB with Google OIDC (steps 1, 3, 5–7 are unchanged) and replace Ollama with **Amazon Bedrock**. That's a code change in `app/llm.py` (the chat, vision and embedding calls) and it changes the privacy story: document text leaves the machine for Bedrock, though it stays in your AWS account. The `data/` folder would move to EFS or S3. It's cheaper when idle and has nothing to patch, but it's a bigger change than the lift-and-shift above.
