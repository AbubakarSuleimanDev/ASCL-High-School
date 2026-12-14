(() => {
  'use strict';

  const cfg = window.GALLERY_CONFIG;
  const LOG = '[Cruise Republic]';
  const debug = (...args) => console.info(LOG, ...args);
  const warn = (...args) => console.warn(LOG, ...args);
  const errorLog = (...args) => console.error(LOG, ...args);
  const $ = (id) => document.getElementById(id);
  const state = { items: [], filter: 'all', search: '', selectedFile: null, unavailableMedia: new Set() };
  const OWNER_KEY = 'harazimiyya_owner_v1';

  // Browser storage can be unavailable or contain malformed data.
  function readOwnerTokens() {
    try {
      const stored = JSON.parse(localStorage.getItem(OWNER_KEY) || '{}');
      return stored && typeof stored === 'object' && !Array.isArray(stored) ? stored : {};
    } catch (err) {
      warn('Saved upload ownership data could not be read. Continuing without it.', err);
      return {};
    }
  }

  const ownerTokens = readOwnerTokens();

  function saveOwnerTokens() {
    try {
      localStorage.setItem(OWNER_KEY, JSON.stringify(ownerTokens));
      return true;
    } catch (err) {
      warn('Upload ownership data could not be saved in this browser.', err);
      return false;
    }
  }

  debug('Application initialized.', {
    apiBaseUrl: cfg?.apiBaseUrl,
    cloudName: cfg?.cloudName,
    uploadPreset: cfg?.uploadPreset
  });

  function toast(message, type = 'success') {
    const node = document.createElement('div');
    node.className = 'toast' + (type === 'error' ? ' error' : '');
    node.textContent = message;
    $('toastRegion').append(node);
    setTimeout(() => node.remove(), 4000);
  }

  async function api(path, options = {}) {
    const url = cfg.apiBaseUrl.replace(/\/$/, '') + path;
    debug('API request:', options.method || 'GET', path);
    const response = await fetch(url, {
      ...options,
      headers: { 'Content-Type': 'application/json', ...(options.headers || {}) }
    });
    debug('API response:', path, response.status, response.statusText);
    return response;
  }

  // Videos play only while sufficiently visible in the gallery.
  const videoObserver = new IntersectionObserver((entries) => {
    entries.forEach((entry) => {
      const video = entry.target;
      if (entry.isIntersecting && !$('viewerDialog').open && document.visibilityState === 'visible') {
        video.play().catch(() => {});
      } else {
        video.pause();
        if (!entry.isIntersecting) {
          try { video.currentTime = 0; } catch (_) {}
        }
      }
    });
  }, { threshold: 0.5 });

  function mediaKey(item) {
    return item.publicId || item.secureUrl;
  }

  function markMediaUnavailable(item) {
    const key = mediaKey(item);
    if (!key || state.unavailableMedia.has(key)) return;
    state.unavailableMedia.add(key);
    warn('Media is unavailable and will be skipped for this page view:', key);
    render();
  }

  // Register load handlers BEFORE assigning src. This prevents fast/cached
  // failures from escaping the handler. One cache-busted retry is attempted.
  // Failure state stays in memory only, so a page reload naturally retries.
  function watchMediaLoad(media, item, context = 'gallery') {
    let retried = false;

    // Images emit "load"; videos emit "loadeddata" when a usable frame
    // is decoded. Listening for "load" on a video misses successful playback.
    const successEvent = media.tagName === 'VIDEO' ? 'loadeddata' : 'load';
    const onLoad = () => {
      media.style.visibility = '';
      media.removeAttribute('aria-hidden');
    };

    const onError = () => {
      media.style.visibility = 'hidden';
      media.setAttribute('aria-hidden', 'true');

      if (!retried) {
        retried = true;
        warn('Media load failed; retrying once:', { publicId: item.publicId, context });
        media.removeEventListener('error', onError);
        if (media.tagName === 'VIDEO') {
          media.pause();
          media.removeAttribute('src');
          media.load();
        } else {
          media.removeAttribute('src');
        }

        setTimeout(() => {
          if (!media.isConnected) return;
          media.addEventListener('error', onError);
          media.addEventListener(successEvent, onLoad, { once: true });
          const retryUrl = new URL(item.secureUrl, window.location.href);
          retryUrl.searchParams.set('__cr_retry', String(Date.now()));
          media.src = retryUrl.href;
          if (media.tagName === 'VIDEO') media.load();
        }, 1200);
        return;
      }

      errorLog('Media remained unavailable after retry:', {
        publicId: item.publicId,
        context,
        mediaError: media.tagName === 'VIDEO' ? (media.error?.message || media.error?.code) : 'image load error'
      });

      // Ask the Worker to verify the asset against Cloudinary. Only the Worker
      // removes the KV record, and only after both resource types confirm 404.
      // A network/CDN failure never becomes proof that an asset was deleted.
      if (item.publicId && ['image', 'video'].includes(item.resourceType)) {
        api('/api/verify', {
          method: 'POST',
          body: JSON.stringify({ publicId: item.publicId, resourceType: item.resourceType })
        }).then(async (res) => {
          const result = await res.json().catch(() => ({}));
          if (!res.ok) warn('Cloudinary verification was inconclusive; record retained:', item.publicId, result.message);
          else if (result.status === 'missing') debug('Confirmed missing asset removed from catalogue:', item.publicId);
          else debug('Cloudinary confirms asset exists; hiding failed delivery for this page view:', item.publicId);
        }).catch((err) => warn('Could not verify failed media with Worker:', item.publicId, err));
      }

      if (context === 'viewer') {
        markMediaUnavailable(item);
        media.remove();
        const fallback = document.createElement('p');
        fallback.className = 'media-error-message';
        fallback.textContent = 'This media is currently unavailable.';
        $('viewerMedia').append(fallback);
        $('viewerTitle').textContent = 'Media unavailable';
        $('viewerCaption').textContent = '';
        $('viewerByline').textContent = '';
        $('deleteItem').classList.add('hidden');
      } else {
        markMediaUnavailable(item);
      }
    };

    media.addEventListener('error', onError);
    media.addEventListener(successEvent, onLoad, { once: true });
    media.src = item.secureUrl;
    if (media.tagName === 'VIDEO') media.load();
  }

  function pauseGalleryVideos() {
    $('galleryGrid').querySelectorAll('video').forEach((video) => video.pause());
  }

  function refreshGalleryVideoPlayback() {
    $('galleryGrid').querySelectorAll('video').forEach((video) => {
      videoObserver.unobserve(video);
      videoObserver.observe(video);
    });
  }

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') {
      pauseGalleryVideos();
    } else if (!$('viewerDialog').open) {
      refreshGalleryVideoPlayback();
    }
  });

  async function loadGallery() {
    $('galleryGrid').querySelectorAll('video').forEach((video) => videoObserver.unobserve(video));
    $('galleryGrid').innerHTML = '<div class="loading"><span class="spinner"></span></div>';

    try {
      const res = await api('/api/gallery');
      const data = await res.json();
      if (!res.ok) throw new Error(data.message || 'Gallery request failed (' + res.status + ').');

      state.items = Array.isArray(data.items) ? data.items : [];
      debug('Gallery loaded:', { count: state.items.length, responseKeys: Object.keys(data || {}) });
      render();
    } catch (err) {
      errorLog('Gallery load failed:', err);
      $('galleryGrid').innerHTML = '';
      $('emptyState').classList.remove('hidden');
      $('resultCount').textContent = 'FEED UNAVAILABLE';
      toast(err.message || 'Could not load feed.', 'error');
    }
  }

  function render() {
    const q = state.search.toLowerCase();
    const items = state.items.filter((item) =>
      item && item.secureUrl &&
      !state.unavailableMedia.has(mediaKey(item)) &&
      (state.filter === 'all' || item.resourceType === state.filter) &&
      (!q || ((item.title || '') + ' ' + (item.caption || '')).toLowerCase().includes(q))
    );

    debug('Rendering gallery:', {
      total: state.items.length,
      visible: items.length,
      filter: state.filter
    });

    // Unregister old video nodes before replacing the grid.
    $('galleryGrid').querySelectorAll('video').forEach((video) => {
      video.pause();
      videoObserver.unobserve(video);
    });
    $('galleryGrid').innerHTML = '';
    $('resultCount').textContent = items.length + ' POSTS';
    $('emptyState').classList.toggle('hidden', items.length !== 0);

    if (!items.length) return;

    const fragment = document.createDocumentFragment();

    items.forEach((item) => {
      const card = document.createElement('article');
      card.className = 'media-card';

      const thumb = document.createElement('div');
      thumb.className = 'media-thumb';

      if (item.resourceType === 'video') {
        const video = document.createElement('video');
        video.muted = true;
        video.playsInline = true;
        video.loop = true;
        video.preload = 'metadata';
        if (item.thumbnailUrl) video.poster = item.thumbnailUrl;
        watchMediaLoad(video, item, 'gallery');
        thumb.append(video);
        videoObserver.observe(video);
      } else {
        const img = document.createElement('img');
        img.alt = item.title || 'Photo';
        img.loading = 'lazy';
        watchMediaLoad(img, item, 'gallery');
        thumb.append(img);
      }

      const overlay = document.createElement('div');
      overlay.className = 'card-overlay';

      const copy = document.createElement('div');
      copy.className = 'card-copy';

      const title = document.createElement('h3');
      title.textContent = item.title || 'A shared moment';

      const by = document.createElement('p');
      by.textContent = '@' + (item.uploader || 'community');

      copy.append(title, by);
      overlay.append(copy);
      thumb.append(overlay);
      card.append(thumb);
      card.addEventListener('click', () => openViewer(item));
      fragment.append(card);
    });

    $('galleryGrid').append(fragment);
  }

  function closeViewerMedia() {
    const media = $('viewerMedia').querySelector('video');
    if (media) {
      media.pause();
      media.removeAttribute('src');
      media.load();
    }
    $('viewerMedia').innerHTML = '';
  }

  function openViewer(item) {
    pauseGalleryVideos();
    closeViewerMedia();

    let media;
    if (item.resourceType === 'video') {
      media = document.createElement('video');
      media.controls = true;
      media.autoplay = true;
      media.playsInline = true;
      watchMediaLoad(media, item, 'viewer');
    } else {
      media = document.createElement('img');
      media.alt = item.title || 'Photo';
      watchMediaLoad(media, item, 'viewer');
    }

    $('viewerMedia').append(media);
    $('viewerTitle').textContent = item.title || 'A shared moment';
    $('viewerCaption').textContent = item.caption || '';
    const createdAt = item.createdAt ? new Date(item.createdAt) : null;
    $('viewerByline').textContent = '@' + (item.uploader || 'community') +
      (createdAt && !Number.isNaN(createdAt.getTime()) ? ' · ' + createdAt.toLocaleDateString() : '');

    $('deleteItem').classList.toggle('hidden', !ownerTokens[item.publicId]);
    $('deleteItem').onclick = async () => {
      if (!confirm('Delete this post?')) return;

      try {
        const response = await api('/api/delete', {
          method: 'POST',
          body: JSON.stringify({
            publicId: item.publicId,
            resourceType: item.resourceType,
            ownerToken: ownerTokens[item.publicId]
          })
        });
        const result = await response.json();
        if (!response.ok) throw new Error(result.message || 'Delete failed (' + response.status + ').');

        delete ownerTokens[item.publicId];
        saveOwnerTokens();
        $('viewerDialog').close();
        await loadGallery();
      } catch (err) {
        errorLog('Delete failed:', err);
        toast(err.message || 'Could not delete this post.', 'error');
      }
    };

    $('viewerDialog').showModal();
    if (item.resourceType === 'video') media.play().catch(() => {});
  }

  // Also runs for Escape-key and backdrop closes, not only the close button.
  $('viewerDialog').addEventListener('close', () => {
    closeViewerMedia();
    refreshGalleryVideoPlayback();
  });

  function validateSelectedFile(file) {
    if (!file) return false;

    const maxBytes = (Number(cfg.maxFileSizeMB) || 50) * 1024 * 1024;
    const isImage = file.type.startsWith('image/');
    const isSupportedVideo = ['video/mp4', 'video/webm'].includes(file.type);

    if (!isImage && !isSupportedVideo) {
      toast('Choose a supported image, MP4 video or WebM video.', 'error');
      return false;
    }
    if (file.size > maxBytes) {
      toast('File is too large. Maximum size is ' + cfg.maxFileSizeMB + ' MB.', 'error');
      return false;
    }
    return true;
  }

  function bind() {
    ['openUploadTop', 'openUploadMobile', 'emptyUpload'].forEach((id) => {
      if ($(id)) {
        $(id).addEventListener('click', (event) => {
          event.preventDefault();
          $('uploadDialog').showModal();
        });
      }
    });

    $('closeUpload').onclick = () => $('uploadDialog').close();
    $('closeViewer').onclick = () => $('viewerDialog').close();

    document.querySelectorAll('.filter').forEach((btn) => btn.addEventListener('click', () => {
      document.querySelectorAll('.filter').forEach((button) => button.classList.remove('active'));
      btn.classList.add('active');
      state.filter = btn.dataset.filter;
      render();
    }));

    $('searchInput').addEventListener('input', (event) => {
      state.search = event.target.value;
      render();
    });

    $('mediaFile').addEventListener('change', (event) => {
      const file = event.target.files[0];
      state.selectedFile = null;

      if (!file) {
        $('filePicked').classList.add('hidden');
        $('fileLabel').textContent = 'Select Media';
        return;
      }

      if (!validateSelectedFile(file)) {
        event.target.value = '';
        $('filePicked').classList.add('hidden');
        $('fileLabel').textContent = 'Select Media';
        return;
      }

      state.selectedFile = file;
      $('fileLabel').textContent = 'File Selected';
      $('filePicked').classList.remove('hidden');
      $('filePicked').textContent = file.name + ' (' + (file.size / 1024 / 1024).toFixed(1) + 'MB)';
    });

    $('uploadForm').addEventListener('submit', async (event) => {
      event.preventDefault();

      if (!state.selectedFile || !validateSelectedFile(state.selectedFile)) {
        toast('Select a supported file within the size limit.', 'error');
        return;
      }

      const btn = $('uploadButton');
      let progressInterval = null;
      btn.disabled = true;
      $('progressWrap').classList.remove('hidden');

      try {
        const formData = new FormData();
        formData.append('file', state.selectedFile);
        formData.append('upload_preset', cfg.uploadPreset);

        let progress = 0;
        progressInterval = setInterval(() => {
          progress = Math.min(progress + 10, 90);
          $('progressBar').style.width = progress + '%';
          $('progressPercent').textContent = progress + '%';
          if (progress >= 90) {
            clearInterval(progressInterval);
            progressInterval = null;
          }
        }, 200);

        const resourceType = state.selectedFile.type.startsWith('video/') ? 'video' : 'image';
        debug('Starting Cloudinary upload:', {
          name: state.selectedFile.name,
          type: state.selectedFile.type,
          size: state.selectedFile.size,
          resourceType
        });

        const cloudinaryRes = await fetch(
          'https://api.cloudinary.com/v1_1/' + cfg.cloudName + '/' + resourceType + '/upload',
          { method: 'POST', body: formData }
        );
        const uploaded = await cloudinaryRes.json();

        if (!cloudinaryRes.ok || !uploaded.public_id || !uploaded.secure_url) {
          throw new Error(uploaded.error?.message || 'Cloudinary upload failed (' + cloudinaryRes.status + ').');
        }

        debug('Cloudinary upload response:', {
          status: cloudinaryRes.status,
          ok: cloudinaryRes.ok,
          publicId: uploaded.public_id,
          resourceType: uploaded.resource_type,
          hasSecureUrl: Boolean(uploaded.secure_url)
        });

        $('progressBar').style.width = '90%';
        $('progressPercent').textContent = '90%';

        const randomBytes = new Uint8Array(32);
        crypto.getRandomValues(randomBytes);
        const token = Array.from(randomBytes, (byte) => byte.toString(16).padStart(2, '0')).join('');

        const registerRes = await api('/api/register', {
          method: 'POST',
          body: JSON.stringify({
            publicId: uploaded.public_id,
            resourceType: uploaded.resource_type,
            ownerToken: token,
            uploader: $('uploaderName').value,
            title: $('mediaTitle').value,
            caption: $('mediaCaption').value
          })
        });
        const registerData = await registerRes.json();

        debug('Gallery registration result:', {
          status: registerRes.status,
          ok: registerRes.ok,
          message: registerData.message,
          registered: Boolean(registerData.item)
        });

        if (!registerRes.ok || !registerData.item) {
          throw new Error(registerData.message || 'Gallery registration failed (' + registerRes.status + ').');
        }

        ownerTokens[uploaded.public_id] = token;
        const ownershipSaved = saveOwnerTokens();
        if (!ownershipSaved) {
          toast('Posted, but this browser could not save your delete permission. Keep this browser data intact.', 'error');
        }

        $('progressBar').style.width = '100%';
        $('progressPercent').textContent = '100%';
        $('uploadDialog').close();
        $('uploadForm').reset();
        state.selectedFile = null;
        $('filePicked').classList.add('hidden');
        $('fileLabel').textContent = 'Select Media';
        if (ownershipSaved) toast('Posted successfully!');
        debug('Upload completed and registered:', uploaded.public_id);
        await loadGallery();
      } catch (err) {
        errorLog('Upload pipeline failed:', err);
        toast(err.message || 'Upload failed. Check the browser console for details.', 'error');
      } finally {
        if (progressInterval !== null) clearInterval(progressInterval);
        btn.disabled = false;
        $('progressWrap').classList.add('hidden');
        $('progressBar').style.width = '0%';
        $('progressPercent').textContent = '0%';
      }
    });
  }

  bind();
  loadGallery();
})();