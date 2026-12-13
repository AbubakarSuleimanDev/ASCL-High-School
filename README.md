# Cruise Republic — Media Gallery

A standalone, single-page public media gallery for Cruise Republic. Visitors can browse, search, filter, upload photos and videos, and remove only uploads they own from the browser they used to upload them.

## Stack

- Static HTML, CSS and JavaScript (host on GitHub Pages).
- Cloudinary unsigned direct uploads.
- Cloudflare Worker + Workers KV for the public catalogue and uploader-token ownership checks.
- No Supabase, login, admin dashboard, or traditional database.

## Existing production integration settings

The following values are intentionally retained to avoid disconnecting the already-configured third-party services. They are integration identifiers/settings, not Cruise Republic branding:

- Cloudinary cloud name: `vtfxzthy`
- Unsigned preset: `harazimiyya_gallery_unsigned`
- Cloudinary asset folder: `harazimiyya-gallery`
- Cloudflare Worker URL: `https://harazimiyya-gallery-api.harazimiyya.workers.dev`
- Worker deployment name: `harazimiyya-gallery-api`
- Workers KV binding/namespace ID: `GALLERY_ASSETS` / existing configured ID

Do not rename the preset, asset folder, Worker deployment, Worker URL, KV binding, or namespace without deliberately migrating the corresponding third-party configuration. Never put the Cloudinary API Secret in `config.js`, GitHub, or browser code.

## 1. Cloudflare Worker setup

The existing Worker is configured in `worker/wrangler.toml`. Its KV namespace binding and production namespace ID are preserved. If setting up a separate environment, create a KV namespace and configure its ID in that file rather than overwriting the production namespace accidentally.

Install Wrangler if needed: `npm install -g wrangler`. From the `worker` directory, authenticate with `wrangler login`. Add Cloudinary credentials as Worker secrets (never paste them into a source file):

```bash
wrangler secret put CLOUDINARY_API_KEY
wrangler secret put CLOUDINARY_API_SECRET
```

Run each command separately and paste only the value at the secure prompt. If a real API secret was ever committed or shared, rotate it in Cloudinary before deploying. Deploy from the `worker` directory with `wrangler deploy`.

The Worker uses the Cloudinary API Key and Secret only on the server to verify an uploaded asset and delete it. The public page never receives those credentials.

## 2. Allowed website origin

The current Worker configuration uses `ALLOWED_ORIGIN = "*"` for cross-origin testing. Before a public launch, restrict it to the exact GitHub Pages or custom-domain origin and redeploy. CORS is not an authentication system; it only controls which browser origins can read responses.

## 3. Frontend configuration

The existing Cloudinary and Worker settings are retained in `config.js`. The production `apiBaseUrl` must continue pointing to the deployed Worker unless the Worker is intentionally migrated. The static page can be hosted at the root of a GitHub Pages repository or a project subpath.

Test locally using a static server (not `file://`):

```bash
python -m http.server 5500
```

Open `http://localhost:5500`.

## 4. Upload and ownership flow

When a visitor uploads, the browser sends the media directly to Cloudinary. It then registers the uploaded asset with the Cloudflare Worker. The browser generates a cryptographically random ownership token and stores it in that browser's local storage. The Worker stores only a SHA-256 hash of the token alongside the media catalogue record. A delete request must present the matching token; the Worker checks it before asking Cloudinary to delete the asset.

This is not account identity. If a visitor clears browser storage, changes browser/device, or loses that browser profile, they lose their deletion permission. Tell contributors to keep their browser data if they may want to delete their uploads later.

## Important limitations and safeguards

- No sign-in means the uploader is represented by a browser-held secret, not a verified real-world identity. Anyone who obtains that token can delete that upload.
- Unsigned Cloudinary presets are public. Restrict formats and folder in Cloudinary, configure account usage limits, and monitor usage. This design is suitable for a portfolio/community demo, not a high-risk public upload service without abuse controls.
- The Worker verifies the Cloudinary asset folder before registering it. The current preset/Worker integration expects the exact folder `harazimiyya-gallery`. Keep that production integration value unchanged unless you update both Cloudinary and the Worker together.
- Cloudinary deletion is permanent. The page asks for confirmation before deleting.
- Existing Cloudinary assets that were uploaded but never registered in Workers KV will not automatically appear in the gallery. They need a deliberate backfill/registration process.
- This project does not include moderation, rate limiting, CAPTCHA, or an abuse-report workflow. Add these before using it for a large, unmoderated public audience.
- Only publish photos/videos that contributors have permission to share.

## Debugging uploads

Open the browser developer tools (F12) and select **Console**. The frontend logs upload stages, HTTP status codes, API response messages, gallery item counts, and media-rendering errors under the `[Cruise Republic]` prefix. It does not log API secrets or ownership tokens. Check the Worker logs in Cloudflare if the browser reports a registration or catalogue error.

If Cloudinary upload succeeds but registration fails, the media may exist in Cloudinary without a corresponding Workers KV catalogue record. Check the exact Worker error, especially the asset-folder validation.

## Project files

```text
index.html
styles.css
config.js
app.js
worker/
  worker.js
  wrangler.toml
README.md
```
