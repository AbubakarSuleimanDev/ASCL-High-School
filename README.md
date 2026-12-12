# Harazimiyya Community Gallery

A standalone, single-page public gallery showcase. Visitors can browse, search, filter, upload photos/videos and remove only the uploads they own from the browser they used to upload them.

## Stack

- Static HTML, CSS and JavaScript (host on GitHub Pages).
- Cloudinary unsigned direct uploads (the preset is public by design).
- Cloudflare Worker + Workers KV for the public catalogue and uploader-token ownership checks.
- No Supabase, login, admin dashboard, or traditional database.

## Cloudinary settings already filled in

- Cloud name: `vtfxzthy`
- Unsigned preset: `harazimiyya_gallery_unsigned`
- Asset folder: `harazimiyya-gallery`

Keep the preset restricted to the image/video formats used by the gallery. The browser checks a 50 MB limit for usability; configure any account-level limits available in your Cloudinary plan too. Never put the Cloudinary API Secret in `config.js`, GitHub, or browser code.

## 1. Create the Cloudflare KV namespace

1. Sign in to Cloudflare and open **Workers & Pages → KV**.
2. Create a namespace named `HARAZIMIYYA_GALLERY_ASSETS`.
3. Copy its namespace ID into `worker/wrangler.toml`, replacing `REPLACE_WITH_KV_NAMESPACE_ID`.
4. Install Wrangler if needed: `npm install -g wrangler`.
5. In a terminal, enter the `worker` directory and authenticate: `wrangler login`.
6. Add both Cloudinary credentials as Worker secrets (never paste them into a source file):

   ```bash
   wrangler secret put CLOUDINARY_API_KEY
   wrangler secret put CLOUDINARY_API_SECRET
   ```

   Run each command separately and paste only the value at the secure prompt. If a real API secret was ever committed or shared, rotate it in Cloudinary before deploying.
7. Deploy from inside the `worker` directory:

   ```bash
   wrangler deploy
   ```
8. Copy the deployed `workers.dev` URL into `apiBaseUrl` in the root `config.js`.

The Worker uses the Cloudinary API Key and Secret only on the server to verify that an uploaded asset exists and to delete it. The public page never receives those credentials.

## 2. Configure the allowed website origin

For initial testing, `ALLOWED_ORIGIN = "*"` allows requests from any website. Before public launch, replace it in `worker/wrangler.toml` with your exact GitHub Pages origin, for example `https://yourusername.github.io`, then deploy again. If you use a custom domain, use that exact origin instead. CORS is not an authentication system; it only controls which browser origins can read responses.

## 3. Configure the gallery frontend

The Cloudinary values are already in `config.js`. Replace only `apiBaseUrl` with your deployed Worker URL. The public page is static and can be hosted at the root of a GitHub Pages repository or a project subpath.

Test locally using a static server (not `file://`):

```bash
python -m http.server 5500
```

Open `http://localhost:5500`.

## 4. How uploader-only deletion works

When a visitor uploads, the browser generates a random ownership token and stores it in that browser's local storage. The Worker stores only a SHA-256 hash of that token alongside the media catalogue record. A delete request must present the matching token; the Worker checks it before asking Cloudinary to delete the asset.

This is not account identity. If a visitor clears browser storage, changes browser/device, or loses that browser profile, they lose their deletion permission. Tell contributors to keep their browser data if they may want to delete their uploads later.

## Important limitations and safeguards

- No sign-in means the uploader is represented by a browser-held secret, not a verified real-world identity. Anyone who obtains that token can delete that upload.
- Unsigned Cloudinary presets are public. A visitor can inspect the page and reuse the preset. Restrict formats and folder in Cloudinary, configure account usage limits, and monitor usage. This design is suitable for a portfolio/community demo, not a high-risk public production upload service without abuse controls.
- The Worker verifies the uploaded asset's Cloudinary folder before registering it. The Cloudinary preset must set the asset folder exactly to `harazimiyya-gallery`. The supplied preset settings already show **Disallow public ID: true**, **Unique filename: true**, and **Use filename: false**; keep those settings. Cloudinary will generate the asset ID, and the app uses that ID for the ownership record.
- Cloudinary deletion is permanent. The page asks for confirmation before deleting.

If registration returns a 400 error after Cloudinary uploads successfully, check the Worker response. A message about the asset folder means the upload preset is not assigning Cloudinary's `asset_folder` exactly to `harazimiyya-gallery`; uploads already in Cloudinary are not automatically registered retroactively.
- This starter does not include moderation, rate limiting, CAPTCHA, or an abuse-report workflow. Add these before using it for a large, unmoderated public audience.
- Only publish photos/videos that contributors have permission to share.

## Files

```text
index.html
styles.css
config.js
app.js
worker/
  worker.js
  wrangler.toml
```
