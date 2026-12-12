# Chrome Web Store publishing

Merging the release-please PR tags `vX.Y.Z`, attaches the tested zip to the GitHub Release, and
`chrome-web-store.yml` uploads **that exact zip** (checksum-verified) and submits it for review.
Nothing reaches the store on an ordinary push to `main`.

What the publish step does, in order:

1. `fetchStatus` pre-flight. It stops if the item is taken down, and fails if the version is older than
   the live one. It does nothing (and succeeds) if this version is already live or already in review,
   so re-running a failed job is always safe.
2. If an **older** version is still in review, it cancels that review and submits the new one, since the
   new version contains those changes. Set `CWS_ON_PENDING=fail` to stop instead.
3. Upload, poll until processed, and check the store read the expected version from the zip.
4. Publish with your `CWS_PUBLISH_TYPE`, optional `CWS_DEPLOY_PERCENTAGE`, and optional `CWS_BLOCK_ON_WARNINGS`.

CI and the release build also flag any **new** permission or host compared with the last release tag.
Adding one means a slower review, and Chrome disables the extension for existing users until they accept.

## One-time setup (about 15 minutes)

You need: the Google account that owns the store listing, the [gcloud CLI](https://cloud.google.com/sdk/docs/install)
and the [GitHub CLI](https://cli.github.com/).

### 1. Google Cloud project and service account

```bash
PROJECT_ID=ai-pulse-release            # any globally unique id
REPO=vinodkakumani/ai-pulse
REPO_ID=1485605005                     # gh api repos/$REPO --jq .id (survives renames, unlike the name)

gcloud projects create "$PROJECT_ID"   # or reuse a project you already have
gcloud config set project "$PROJECT_ID"
gcloud services enable chromewebstore.googleapis.com iam.googleapis.com \
  iamcredentials.googleapis.com sts.googleapis.com

gcloud iam service-accounts create cws-publisher --display-name="AI Pulse CWS publisher"
SA="cws-publisher@$PROJECT_ID.iam.gserviceaccount.com"
PROJECT_NUMBER=$(gcloud projects describe "$PROJECT_ID" --format='value(projectNumber)')
```

The service account needs no IAM roles. Its only power is what the Chrome Web Store grants it in step 3.

### 2. Workload Identity Federation (keyless: no secret stored in GitHub)

```bash
gcloud iam workload-identity-pools create github --location=global --display-name="GitHub Actions"

# Only this repository, and only jobs running in the chrome-web-store environment, can get a token.
gcloud iam workload-identity-pools providers create-oidc ai-pulse \
  --location=global --workload-identity-pool=github \
  --issuer-uri="https://token.actions.githubusercontent.com" \
  --attribute-mapping="google.subject=assertion.sub,attribute.repository_id=assertion.repository_id,attribute.environment=assertion.environment" \
  --attribute-condition="assertion.repository_id=='$REPO_ID' && assertion.environment=='chrome-web-store'"

gcloud iam service-accounts add-iam-policy-binding "$SA" \
  --role=roles/iam.workloadIdentityUser \
  --member="principalSet://iam.googleapis.com/projects/$PROJECT_NUMBER/locations/global/workloadIdentityPools/github/attribute.repository_id/$REPO_ID"

echo "GCP_WORKLOAD_IDENTITY_PROVIDER=projects/$PROJECT_NUMBER/locations/global/workloadIdentityPools/github/providers/ai-pulse"
echo "CWS_SERVICE_ACCOUNT=$SA"
```

### 3. Let the service account publish

1. Open the [Chrome Web Store Developer Dashboard](https://chrome.google.com/webstore/devconsole) → **Account**.
2. Under **Service account**, add the `$SA` email from step 1. (A publisher can have only one.)
3. Copy your **Publisher ID** from the same page, and the **extension ID** (32 letters) from the item page.

### 4. GitHub environment and variables

1. Repo **Settings → Environments → New environment** named `chrome-web-store`.
   - **Deployment branches and tags:** "Selected branches and tags", add `main`.
   - Optional: **Required reviewers** = you, if you want to click Approve before each upload.
2. Set the variables:

```bash
R=vinodkakumani/ai-pulse
gh variable set CWS_PUBLISHER_ID  -R $R --body "<publisher id>"
gh variable set CWS_EXTENSION_ID  -R $R --body "<extension id>"
gh variable set GCP_WORKLOAD_IDENTITY_PROVIDER -R $R --body "projects/…/providers/ai-pulse"
gh variable set CWS_SERVICE_ACCOUNT -R $R --body "cws-publisher@<project>.iam.gserviceaccount.com"
gh variable set CWS_ENABLED -R $R --body true   # must be a repository variable, not an environment one
```

3. Smoke test without publishing anything: **Actions → Chrome Web Store → Run workflow → `status`**.
   It should print the live version. The next merged release PR then publishes automatically.

### Fallback: OAuth refresh token (only if you can't use a service account)

Skip this if step 2 works. Refresh tokens are the usual reason these pipelines break later.

1. In the same project: **APIs & Services → OAuth consent screen**, External, add yourself, then
   **Publish app → In production**. While the app is in "Testing", Google expires refresh tokens after
   **7 days** and the release fails with `invalid_grant`. (Unverified is fine for your own account.)
2. **Credentials → Create credentials → OAuth client ID → Web application**, with the authorised redirect
   URI `https://developers.google.com/oauthplayground`.
3. Open the [OAuth 2.0 Playground](https://developers.google.com/oauthplayground), click the gear,
   tick **Use your own OAuth credentials** and paste the client ID and secret. In step 1 enter the scope
   `https://www.googleapis.com/auth/chromewebstore`, authorise with the account that owns the listing,
   then **Exchange authorization code for tokens** and copy the refresh token.
4. Store them, and leave `GCP_WORKLOAD_IDENTITY_PROVIDER` unset:

```bash
gh secret set CWS_CLIENT_ID     -R $R --env chrome-web-store
gh secret set CWS_CLIENT_SECRET -R $R --env chrome-web-store
gh secret set CWS_REFRESH_TOKEN -R $R --env chrome-web-store
```

## Knobs (repository or environment variables)

| Variable | Default | Effect |
|---|---|---|
| `CWS_PUBLISH_TYPE` | `DEFAULT_PUBLISH` | `STAGED_PUBLISH` holds an approved version until you click Publish in the dashboard. |
| `CWS_DEPLOY_PERCENTAGE` | unset (100%) | Initial rollout percentage. The store only allows this above 10,000 weekly active users. |
| `CWS_ON_PENDING` | `cancel` | `fail` stops instead of superseding an older version in review. |
| `CWS_BLOCK_ON_WARNINGS` | unset | `true` fails the submit on any store validation warning. |

## Day-2 operations

**Actions → Chrome Web Store → Run workflow**, then choose:

- `status`: live and submitted versions, rollout percentage, policy flags.
- `publish` + tag: re-submit an existing release, e.g. after fixing a rejection in the listing.
- `rollout` + percent: raise a partial rollout (10k+ users only).
- `rollback`: republish the previous package to everyone. Then ship a fix as a new version.
- `cancel`: withdraw the version in review.

Locally, with the same env vars: `node scripts/cws.mjs status`.
