(() => {
  'use strict';
  const cfg = window.GALLERY_CONFIG;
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

  function api(path, options={}) {
    return fetch(`${cfg.apiBaseUrl.replace(/\/$/, '')}${path}`, { ...options, headers: { 'Content-Type':'application/json', ...(options.headers||{}) } });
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
      state.items = Array.isArray(data.items) ? data.items : []; 
      render();
    } catch (err) {
      $('galleryGrid').innerHTML = ''; 
      $('emptyState').classList.remove('hidden'); 
      toast('Could not load feed.', 'error');
    }
  }

  function render(){
    const q = state.search.toLowerCase();
    const items = state.items.filter(item => (state.filter === 'all' || item.resourceType === state.filter) && (!q || `${item.title||''} ${item.caption||''}`.toLowerCase().includes(q)));
    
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
      
      if (item.resourceType === 'video') {
        const video = document.createElement('video'); 
        video.src = item.secureUrl; 
        video.muted = true; 
        video.playsInline = true; 
        video.loop = true;
        // We don't set autoplay attribute here; the IntersectionObserver handles it
        thumb.append(video);
        
        // Register this specific video with the observer
        videoObserver.observe(video);
        
      } else { 
        const img=document.createElement('img'); 
        img.src=item.secureUrl; img.alt=item.title||'Photo'; img.loading='lazy'; 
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
      await api('/api/delete', { method:'POST', body: JSON.stringify({ publicId:item.publicId, resourceType:item.resourceType, ownerToken:ownerTokens[item.publicId] }) });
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

        const res = await fetch(`https://api.cloudinary.com/v1_1/${cfg.cloudName}/${state.selectedFile.type.startsWith('video')?'video':'image'}/upload`, { method: 'POST', body: formData });
        const uploaded = await res.json();
        clearInterval(interval);
        
        $('progressBar').style.width = '100%';
        $('progressPercent').textContent = '100%';

        const token = crypto.randomUUID();
        await api('/api/register', {
          method: 'POST',
          body: JSON.stringify({
            publicId: uploaded.public_id,
            resourceType: uploaded.resource_type,
            ownerToken: token,
            uploader: $('uploaderName').value,
            title: $('mediaTitle').value,
            caption: $('mediaCaption').value,
            secureUrl: uploaded.secure_url,
            createdAt: uploaded.created_at
          })
        });

        ownerTokens[uploaded.public_id] = token;
        localStorage.setItem(OWNER_KEY, JSON.stringify(ownerTokens));
        
        $('uploadDialog').close();
        toast('Posted successfully!');
        loadGallery();
      } catch (err) {
        toast('Upload failed', 'error');
      } finally {
        btn.disabled = false;
        $('progressWrap').classList.add('hidden');
      }
    });
  }

  bind();
  loadGallery();
})();