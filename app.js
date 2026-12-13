(() => {
  'use strict';
  const cfg = window.GALLERY_CONFIG;
  const LOG = '[Cruise Republic]';
  const debug = (...args) => console.info(LOG, ...args);
  const warn = (...args) => console.warn(LOG, ...args);
  const errorLog = (...args) => console.error(LOG, ...args);
  debug('Application initialized.', { apiBaseUrl: cfg?.apiBaseUrl, cloudName: cfg?.cloudName, uploadPreset: cfg?.uploadPreset });
  const $ = (id) => document.getElementById(id);
  const state = { items: [], filter: 'all', search: '', selectedFile: null, xhr: null };
  const OWNER_KEY = 'harazimiyya_owner_v1';
  const ownerTokens = JSON.parse(localStorage.getItem(OWNER_KEY) || '{}');

  function toast(message, type='success') {
    const node = document.createElement('div'); 
    node.className = `toast ${type === 'error' ? 'error' : ''}`; 
    node.textContent = message;
    $('toastRegion').append(node); 
    setTimeout(() => node.remove(), 4000);
  }

  async function api(path, options={}) {
    const url = `${cfg.apiBaseUrl.replace(/\/$/, '')}${path}`;
    debug('API request:', options.method || 'GET', path);
    const response = await fetch(url, { ...options, headers: { 'Content-Type':'application/json', ...(options.headers||{}) } });
    debug('API response:', path, response.status, response.statusText);
    return response;
  }

  // ==========================================
  // AUTO-PLAY OBSERVER (TikTok Logic)
  // ==========================================
  const videoObserver = new IntersectionObserver((entries) => {
    entries.forEach(entry => {
      const video = entry.target;
      if (entry.isIntersecting) {
        // Play when visible (catch handles if browser blocks it)
        video.play().catch(() => {});
      } else {
        // Pause and reset when scrolled away
        video.pause();
        video.currentTime = 0;
      }
    });
  }, { threshold: 0.5 }); // Triggers when 50% of the video is visible

  async function loadGallery() {
    $('galleryGrid').innerHTML = '<div class="loading"><span class="spinner"></span></div>';
    try {
      const res = await api('/api/gallery');
      const data = await res.json();
      if (!res.ok) throw new Error(data.message || `Gallery request failed (${res.status}).`);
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

  function render(){
    const q = state.search.toLowerCase();
    const items = state.items.filter(item => (state.filter === 'all' || item.resourceType === state.filter) && (!q || `${item.title||''} ${item.caption||''}`.toLowerCase().includes(q)));
    debug('Rendering gallery:', { total: state.items.length, visible: items.length, filter: state.filter });
    
    $('resultCount').textContent = `${items.length} POSTS`;
    $('galleryGrid').innerHTML = '';
    $('emptyState').classList.toggle('hidden', items.length !== 0);

    if (!items.length) return;

    const fragment = document.createDocumentFragment();
    
    items.forEach((item) => {
      const card = document.createElement('article'); 
      card.className = 'media-card';
      
      const thumb = document.createElement('div'); 
      thumb.className = 'media-thumb';
      
      if (!item.secureUrl) { warn('Skipping media item without secureUrl:', { publicId: item.publicId, resourceType: item.resourceType }); return; }
      if (item.resourceType === 'video') {
        const video = document.createElement('video'); 
        video.src = item.secureUrl; 
        video.muted = true; 
        video.playsInline = true; 
        video.loop = true;
        video.addEventListener('error', () => errorLog('Video failed to load:', { publicId: item.publicId, url: item.secureUrl, mediaError: video.error?.message || video.error?.code }));
        // We don't set autoplay attribute here; the IntersectionObserver handles it
        thumb.append(video);
        
        // Register this specific video with the observer
        videoObserver.observe(video);
        
      } else { 
        const img=document.createElement('img'); 
        img.src=item.secureUrl; img.alt=item.title||'Photo'; img.loading='lazy';
        img.addEventListener('error', () => errorLog('Image failed to load:', { publicId: item.publicId, url: item.secureUrl }));
        thumb.append(img); 
      }
      
      const overlay = document.createElement('div'); 
      overlay.className = 'card-overlay';
      
      const copy = document.createElement('div');
      copy.className = 'card-copy';
      const title = document.createElement('h3');
      title.textContent = item.title || 'A shared moment';
      const by = document.createElement('p');
      by.textContent = `@${item.uploader || 'community'}`;
      
      copy.append(title, by);
      overlay.append(copy);
      thumb.append(overlay);
      
      card.append(thumb);
      card.addEventListener('click',()=>openViewer(item));
      
      fragment.append(card);
    }); 
    $('galleryGrid').append(fragment);
  }

  function openViewer(item){
    $('viewerMedia').innerHTML = '';
    let media;
    if(item.resourceType==='video'){
      media=document.createElement('video');
      media.src=item.secureUrl; media.controls=true; media.autoplay=true; media.playsInline=true;
    } else {
      media=document.createElement('img');
      media.src=item.secureUrl;
    }
    $('viewerMedia').append(media);
    $('viewerTitle').textContent=item.title||'A shared moment';
    $('viewerCaption').textContent=item.caption||'';
    $('viewerByline').textContent=`@${item.uploader||'community'} · ${new Date(item.createdAt).toLocaleDateString()}`;
    
    $('deleteItem').classList.toggle('hidden', !ownerTokens[item.publicId]);
    $('deleteItem').onclick = async () => {
      if(!confirm('Delete this post?')) return;
      try {
        const response = await api('/api/delete', { method:'POST', body: JSON.stringify({ publicId:item.publicId, resourceType:item.resourceType, ownerToken:ownerTokens[item.publicId] }) });
        const result = await response.json();
        if (!response.ok) throw new Error(result.message || `Delete failed (${response.status}).`);
      } catch (err) { errorLog('Delete failed:', err); toast(err.message || 'Could not delete this post.', 'error'); return; }
      delete ownerTokens[item.publicId];
      localStorage.setItem(OWNER_KEY, JSON.stringify(ownerTokens));
      $('viewerDialog').close();
      loadGallery();
    };
    
    $('viewerDialog').showModal();
  }

  function bind(){
    ['openUploadTop', 'openUploadMobile', 'emptyUpload'].forEach(id => {
      if($(id)) $(id).addEventListener('click', () => $('uploadDialog').showModal());
    });
    $('closeUpload').onclick = () => $('uploadDialog').close();
    $('closeViewer').onclick = () => $('viewerDialog').close();
    
    document.querySelectorAll('.filter').forEach(btn => btn.addEventListener('click', () => {
      document.querySelectorAll('.filter').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      state.filter = btn.dataset.filter;
      render();
    }));

    $('searchInput').addEventListener('input', (e) => { state.search = e.target.value; render(); });

    $('mediaFile').addEventListener('change', (e) => {
      const f = e.target.files[0];
      if(f) {
        state.selectedFile = f;
        $('fileLabel').textContent = 'File Selected';
        $('filePicked').classList.remove('hidden');
        $('filePicked').textContent = `${f.name} (${(f.size/1024/1024).toFixed(1)}MB)`;
      }
    });

    $('uploadForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      if(!state.selectedFile) return toast('Select a file', 'error');
      
      const btn = $('uploadButton'); btn.disabled = true;
      $('progressWrap').classList.remove('hidden');
      
      try {
        const formData = new FormData();
        formData.append('file', state.selectedFile);
        formData.append('upload_preset', cfg.uploadPreset);
        
        let p = 0;
        const interval = setInterval(() => {
          p += 10; if(p > 90) clearInterval(interval);
          $('progressBar').style.width = `${p}%`;
          $('progressPercent').textContent = `${p}%`;
        }, 200);

        const resourceType = state.selectedFile.type.startsWith('video') ? 'video' : 'image';
        debug('Starting Cloudinary upload:', { name: state.selectedFile.name, type: state.selectedFile.type, size: state.selectedFile.size, resourceType });
        const cloudinaryRes = await fetch(`https://api.cloudinary.com/v1_1/${cfg.cloudName}/${resourceType}/upload`, { method: 'POST', body: formData });
        const uploaded = await cloudinaryRes.json();
        clearInterval(interval);
        debug('Cloudinary upload response:', { status: cloudinaryRes.status, ok: cloudinaryRes.ok, publicId: uploaded.public_id, resourceType: uploaded.resource_type, hasSecureUrl: Boolean(uploaded.secure_url), error: uploaded.error?.message });
        if (!cloudinaryRes.ok || !uploaded.public_id || !uploaded.secure_url) {
          throw new Error(uploaded.error?.message || `Cloudinary upload failed (${cloudinaryRes.status}).`);
        }

        $('progressBar').style.width = '90%';
        $('progressPercent').textContent = '90%';

        // Worker requires at least 40 characters; use 32 random bytes (64 hex characters).
        const randomBytes = new Uint8Array(32);
        crypto.getRandomValues(randomBytes);
        const token = Array.from(randomBytes, byte => byte.toString(16).padStart(2, '0')).join('');
        debug('Registering Cloudinary asset with gallery API:', { publicId: uploaded.public_id, resourceType: uploaded.resource_type, tokenLength: token.length });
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
        debug('Gallery registration result:', { status: registerRes.status, ok: registerRes.ok, message: registerData.message, registered: Boolean(registerData.item) });
        if (!registerRes.ok || !registerData.item) {
          throw new Error(registerData.message || `Gallery registration failed (${registerRes.status}).`);
        }

        ownerTokens[uploaded.public_id] = token;
        localStorage.setItem(OWNER_KEY, JSON.stringify(ownerTokens));
        $('progressBar').style.width = '100%';
        $('progressPercent').textContent = '100%';
        $('uploadDialog').close();
        $('uploadForm').reset();
        state.selectedFile = null;
        $('filePicked').classList.add('hidden');
        $('fileLabel').textContent = 'Select Media';
        toast('Posted successfully!');
        debug('Upload completed and registered:', uploaded.public_id);
        await loadGallery();
      } catch (err) {
        errorLog('Upload pipeline failed:', err);
        toast(err.message || 'Upload failed. Check the browser console for details.', 'error');
      } finally {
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