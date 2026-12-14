const JSON_HEADERS = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' };

function response(data, status = 200, origin = '*') {
  return new Response(JSON.stringify(data), { status, headers: { ...JSON_HEADERS, 'access-control-allow-origin': origin, 'access-control-allow-methods': 'GET,POST,OPTIONS', 'access-control-allow-headers': 'Content-Type' } });
}
function cleanText(value, max) { return String(value || '').trim().slice(0, max); }
async function sha256(value) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, '0')).join('');
}
function normalizePublicId(value) { return String(value || '').trim().replace(/^\/+|\/+$/g, ''); }
function validPublicId(value) { return typeof value === 'string' && value.length >= 8 && value.length <= 200 && /^[A-Za-z0-9_-]+(\/[A-Za-z0-9_-]+)*$/.test(value); }
function cloudinaryPathId(publicId) { return publicId.split('/').map(encodeURIComponent).join('/'); }
function cloudinaryAuth(env) { return 'Basic ' + btoa(`${env.CLOUDINARY_API_KEY}:${env.CLOUDINARY_API_SECRET}`); }
async function cloudinaryAsset(env, resourceType, publicId) {
  const url = `https://api.cloudinary.com/v1_1/${env.CLOUDINARY_CLOUD_NAME}/resources/${resourceType}/upload/${cloudinaryPathId(publicId)}`;
  const res = await fetch(url, { headers: { authorization: cloudinaryAuth(env) } });
  if (!res.ok) return { error: `Cloudinary verification failed with status ${res.status}. Check the Worker API credentials.` };
  return { asset: await res.json() };
}

async function inspectCloudinaryAsset(env, resourceType, publicId) {
  const url = `https://api.cloudinary.com/v1_1/${env.CLOUDINARY_CLOUD_NAME}/resources/${resourceType}/upload/${cloudinaryPathId(publicId)}`;

  try {
    const res = await fetch(url, { headers: { authorization: cloudinaryAuth(env) } });
    if (res.status === 404) return { status: 'missing' };
    if (res.status === 420 || res.status === 429) return { status: 'rate_limited', httpStatus: res.status };
    if (!res.ok) return { status: 'error', httpStatus: res.status };

    const asset = await res.json();
    if (!asset || asset.public_id !== publicId) return { status: 'error', httpStatus: 200 };
    if (asset.status === 'deleted' || asset.status === 'not_found') return { status: 'missing' };
    if (asset.status && asset.status !== 'active') return { status: 'error', httpStatus: 200 };

    return { status: 'found', asset };
  } catch (error) {
    return { status: 'error', message: error?.message || 'Cloudinary request failed.' };
  }
}

function thumbnailUrlFor(resourceType, secureUrl) {
  if (resourceType !== 'video') return secureUrl;
  return secureUrl
    .replace('/video/upload/', '/video/upload/so_0/')
    .replace(/\.(mp4|webm)(\?.*)?$/i, '.jpg');
}

// Existing catalogue entries are checked gradually to stay within Cloudinary's
// Admin API rate limit and Cloudflare's Free Worker subrequest allowance.
const RECONCILE_BATCH_SIZE = 20;
const RECONCILE_INTERVAL_MS = 36 * 60 * 60 * 1000;

async function reconcileOneRecord(env, key, record) {
  const checkedAt = new Date().toISOString();
  const currentType = record.resourceType;
  const current = await inspectCloudinaryAsset(env, currentType, record.publicId);

  if (current.status === 'found') {
    const secureUrl = current.asset.secure_url || record.secureUrl;
    const updated = {
      ...record,
      secureUrl,
      createdAt: current.asset.created_at || record.createdAt
    };
    if (currentType === 'video' && current.asset.secure_url) {
      updated.thumbnailUrl = thumbnailUrlFor('video', current.asset.secure_url);
    }
    await env.GALLERY_ASSETS.put(key, JSON.stringify(updated), {
      metadata: { cloudinaryCheckedAt: checkedAt }
    });
    return 'verified';
  }

  if (current.status === 'rate_limited' || current.status === 'error') return 'blocked';

  // A record with the wrong resource type must not be deleted just because its
  // first lookup returned 404. Check the other supported type before cleanup.
  const alternateType = currentType === 'image' ? 'video' : 'image';
  const alternate = await inspectCloudinaryAsset(env, alternateType, record.publicId);

  if (alternate.status === 'found') {
    const secureUrl = alternate.asset.secure_url || record.secureUrl;
    const updated = {
      ...record,
      resourceType: alternateType,
      secureUrl,
      thumbnailUrl: thumbnailUrlFor(alternateType, secureUrl),
      createdAt: alternate.asset.created_at || record.createdAt
    };
    await env.GALLERY_ASSETS.put(key, JSON.stringify(updated), {
      metadata: { cloudinaryCheckedAt: checkedAt }
    });
    return 'corrected';
  }

  if (alternate.status === 'missing') {
    await env.GALLERY_ASSETS.delete(key);
    return 'removed';
  }

  return 'blocked';
}

async function reconcileGalleryAssets(env) {
  const listed = await env.GALLERY_ASSETS.list({ prefix: 'asset:', limit: 1000 });
  const now = Date.now();

  const candidates = listed.keys
    .map((key) => {
      const rawCheckedAt = key.metadata?.cloudinaryCheckedAt;
      const parsed = rawCheckedAt ? Date.parse(rawCheckedAt) : 0;
      return { key, checkedAt: Number.isFinite(parsed) ? parsed : 0 };
    })
    .filter((entry) => !entry.checkedAt || now - entry.checkedAt >= RECONCILE_INTERVAL_MS)
    .sort((a, b) => a.checkedAt - b.checkedAt)
    .slice(0, RECONCILE_BATCH_SIZE);

  const totals = { checked: 0, removed: 0, corrected: 0, blocked: 0 };

  for (const entry of candidates) {
    const record = await env.GALLERY_ASSETS.get(entry.key.name, 'json');
    if (!record || !validPublicId(record.publicId) || !['image', 'video'].includes(record.resourceType)) {
      continue;
    }

    const result = await reconcileOneRecord(env, entry.key.name, record);
    totals.checked += 1;
    if (result === 'removed') totals.removed += 1;
    else if (result === 'corrected') totals.corrected += 1;
    else if (result === 'blocked') {
      totals.blocked += 1;
      // Stop on credentials, connectivity, or rate-limit errors. Do not treat
      // an uncertain result as proof that an asset has been deleted.
      break;
    }
  }

  console.info('[Cruise Republic Worker] Cloudinary catalogue reconciliation:', totals);
  return totals;
}
async function deleteCloudinaryAsset(env, resourceType, publicId) {
  const url = `https://api.cloudinary.com/v1_1/${env.CLOUDINARY_CLOUD_NAME}/resources/${resourceType}/upload`;
  const res = await fetch(url, { method: 'DELETE', headers: { authorization: cloudinaryAuth(env), 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ 'public_ids[]': publicId, invalidate: 'true' }) });
  // Deletion is idempotent: an asset already removed directly in Cloudinary
  // is also considered successfully absent, so its KV record can be removed.
  if (res.status === 404) return true;
  if (!res.ok) return false;
  const data = await res.json();
  return data.deleted && data.deleted[publicId] === 'deleted';
}
export default {
  async scheduled(controller, env) {
    console.info('[Cruise Republic Worker] Scheduled Cloudinary catalogue check started:', {
      cron: controller.cron,
      scheduledTime: controller.scheduledTime
    });
    await reconcileGalleryAssets(env);
  },
  async fetch(request, env) {
    const origin = env.ALLOWED_ORIGIN || '*';
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: { 'access-control-allow-origin': origin, 'access-control-allow-methods': 'GET,POST,OPTIONS', 'access-control-allow-headers': 'Content-Type', 'access-control-max-age': '86400' } });
    const url = new URL(request.url);
    try {
      if (request.method === 'GET' && url.pathname === '/api/gallery') {
        console.info('[Cruise Republic Worker] Gallery catalogue requested.');
        const listed = await env.GALLERY_ASSETS.list({ prefix: 'asset:', limit: 1000 });
        const items = (await Promise.all(listed.keys.map(k => env.GALLERY_ASSETS.get(k.name, 'json')))).filter(Boolean).sort((a,b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
        console.info('[Cruise Republic Worker] Gallery catalogue loaded:', { listed: listed.keys.length, validRecords: items.length });
        return response({ items }, 200, origin);
      }
      if (request.method === 'POST' && url.pathname === '/api/verify') {
        const body = await request.json();
        const publicId = normalizePublicId(cleanText(body.publicId, 200));
        const requestedType = body.resourceType;

        if (!validPublicId(publicId) || !['image', 'video'].includes(requestedType)) {
          return response({ message: 'Invalid media verification request.' }, 400, origin);
        }

        const key = `asset:${publicId}`;
        const record = await env.GALLERY_ASSETS.get(key, 'json');
        if (!record) return response({ status: 'missing' }, 200, origin);

        // Trust the stored resource type, not the browser's claim.
        const currentType = ['image', 'video'].includes(record.resourceType)
          ? record.resourceType
          : requestedType;
        const current = await inspectCloudinaryAsset(env, currentType, publicId);

        if (current.status === 'found') {
          const secureUrl = current.asset.secure_url || record.secureUrl;
          const updated = {
            ...record,
            resourceType: currentType,
            secureUrl,
            thumbnailUrl: thumbnailUrlFor(currentType, secureUrl),
            createdAt: current.asset.created_at || record.createdAt
          };
          await env.GALLERY_ASSETS.put(key, JSON.stringify(updated), {
            metadata: { cloudinaryCheckedAt: new Date().toISOString() }
          });
          return response({ status: 'found' }, 200, origin);
        }

        if (current.status === 'error' || current.status === 'rate_limited') {
          return response({ status: 'unknown', message: 'Cloudinary could not verify this media right now. The gallery record was retained.' }, 503, origin);
        }

        // Cloudinary may report an asset under the other resource type.
        const alternateType = currentType === 'image' ? 'video' : 'image';
        const alternate = await inspectCloudinaryAsset(env, alternateType, publicId);

        if (alternate.status === 'found') {
          const secureUrl = alternate.asset.secure_url || record.secureUrl;
          const updated = {
            ...record,
            resourceType: alternateType,
            secureUrl,
            thumbnailUrl: thumbnailUrlFor(alternateType, secureUrl),
            createdAt: alternate.asset.created_at || record.createdAt
          };
          await env.GALLERY_ASSETS.put(key, JSON.stringify(updated), {
            metadata: { cloudinaryCheckedAt: new Date().toISOString() }
          });
          return response({ status: 'found', correctedResourceType: alternateType }, 200, origin);
        }

        if (alternate.status === 'error' || alternate.status === 'rate_limited') {
          return response({ status: 'unknown', message: 'Cloudinary verification was inconclusive. The gallery record was retained.' }, 503, origin);
        }

        // Both resource types returned confirmed 404/missing.
        await env.GALLERY_ASSETS.delete(key);
        console.info('[Cruise Republic Worker] Confirmed missing Cloudinary asset removed:', publicId);
        return response({ status: 'missing' }, 200, origin);
      }

      if (request.method === 'POST' && url.pathname === '/api/register') {
        const body = await request.json();
        const publicId = normalizePublicId(cleanText(body.publicId, 200)); const resourceType = body.resourceType;
        console.info('[Cruise Republic Worker] Registration requested:', { publicId, resourceType, ownerTokenLength: typeof body.ownerToken === 'string' ? body.ownerToken.length : 0 });
        if (!validPublicId(publicId) || !['image','video'].includes(resourceType) || typeof body.ownerToken !== 'string' || body.ownerToken.length < 40) {
          console.warn('[Cruise Republic Worker] Registration rejected: invalid upload details.', { publicIdValid: validPublicId(publicId), resourceType, ownerTokenLength: typeof body.ownerToken === 'string' ? body.ownerToken.length : 0 });
          return response({ message: 'Invalid upload details.' }, 400, origin);
        }
        const recordKey = `asset:${publicId}`;
        const existingRecord = await env.GALLERY_ASSETS.get(recordKey, 'json');
        if (existingRecord) {
          console.warn('[Cruise Republic Worker] Duplicate registration prevented:', publicId);
          return response({ message: 'This media item is already registered.' }, 409, origin);
        }

        const lookup = await cloudinaryAsset(env, resourceType, publicId);
        if (lookup.error) { console.error('[Cruise Republic Worker] Cloudinary verification failed:', lookup.error); return response({ message: lookup.error }, 502, origin); }
        const asset = lookup.asset;
        const expectedFolder = env.ASSET_FOLDER || 'harazimiyya-gallery';
        if (!asset) { console.warn('[Cruise Republic Worker] Cloudinary asset not found:', publicId); return response({ message: 'Cloudinary could not find this upload.' }, 400, origin); }
        if (asset.resource_type !== resourceType) { console.warn('[Cruise Republic Worker] Resource type mismatch:', { expected: resourceType, actual: asset.resource_type }); return response({ message: `Cloudinary reports this upload as ${asset.resource_type}, not ${resourceType}.` }, 400, origin); }
        const maxFileSizeBytes = 50 * 1024 * 1024;
        if (Number(asset.bytes) > maxFileSizeBytes) {
          console.warn('[Cruise Republic Worker] Upload rejected: file exceeds the 50 MB limit.', { publicId, bytes: asset.bytes });
          return response({ message: 'File is too large. Maximum size is 50 MB.' }, 413, origin);
        }
        if (asset.asset_folder !== expectedFolder) { console.warn('[Cruise Republic Worker] Asset folder mismatch:', { actual: asset.asset_folder || '', expected: expectedFolder }); return response({ message: `Cloudinary asset folder is "${asset.asset_folder || ''}"; expected "${expectedFolder}".` }, 400, origin); }
        const record = {
          publicId, resourceType, secureUrl: asset.secure_url,
          thumbnailUrl: resourceType === 'video' ? asset.secure_url.replace('/video/upload/','/video/upload/so_0/').replace(/\.(mp4|webm)(\?.*)?$/i, '.jpg') : asset.secure_url,
          title: cleanText(body.title, 80), caption: cleanText(body.caption, 240), uploader: cleanText(body.uploader, 48) || 'Community member',
          createdAt: asset.created_at, ownerHash: await sha256(body.ownerToken)
        };
        await env.GALLERY_ASSETS.put(recordKey, JSON.stringify(record), {
          metadata: { cloudinaryCheckedAt: new Date().toISOString() }
        });
        console.info('[Cruise Republic Worker] Asset registered successfully:', { publicId, resourceType });
        const { ownerHash, ...publicRecord } = record;
        return response({ item: publicRecord }, 201, origin);
      }
      if (request.method === 'POST' && url.pathname === '/api/delete') {
        console.info('[Cruise Republic Worker] Delete request received.');
        const body = await request.json(); const publicId = normalizePublicId(cleanText(body.publicId, 200)); const resourceType = body.resourceType;
        if (!validPublicId(publicId) || !['image','video'].includes(resourceType) || typeof body.ownerToken !== 'string') return response({ message: 'Invalid request.' }, 400, origin);
        const key = `asset:${publicId}`; const record = await env.GALLERY_ASSETS.get(key, 'json');
        if (!record || record.resourceType !== resourceType || record.ownerHash !== await sha256(body.ownerToken)) return response({ message: 'This upload could not be verified.' }, 403, origin);
        const deleted = await deleteCloudinaryAsset(env, resourceType, publicId);
        if (!deleted) return response({ message: 'The item could not be removed right now.' }, 502, origin);
        await env.GALLERY_ASSETS.delete(key);
        return response({ success: true }, 200, origin);
      }
      return response({ message: 'Not found.' }, 404, origin);
    } catch (error) {
      console.error('[Cruise Republic Worker] Unhandled request error:', error);
      return response({ message: 'Something went wrong.' }, 500, origin);
    }
  }
};
