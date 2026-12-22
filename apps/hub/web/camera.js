/* Câmera: UMA foto por vez, anexada à mensagem que o dono está escrevendo. Nunca grava vídeo e nunca
 * liga sozinha. No celular abre a câmera do próprio aparelho; no computador (navegador e app desktop)
 * abre uma prévia aqui. A foto sai reduzida e sem os dados do arquivo original (local, aparelho). */
(function (root) {
  'use strict';
  const MAX_SIDE = 1568, QUALITY = 0.85;
  function fit(width, height, max) {
    const scale = Math.min(1, (max || MAX_SIDE) / Math.max(width, height, 1));
    return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
  }
  /** Onde a foto é tirada. O app do iPhone usa a prévia: a câmera do sistema derruba um app instalado
   *  antes de a permissão existir, e a prévia só recebe uma recusa. */
  function captureMode(env) {
    if (env.native === 'ios') return 'preview';
    if (env.native === 'android' || env.touch) return 'device';
    return 'preview';
  }
  function failure(error) {
    const name = String(error && error.name || '');
    if (name === 'NotAllowedError' || name === 'SecurityError') return 'A câmera está bloqueada para o Jarvis. Libere o acesso nas permissões do navegador ou do sistema.';
    if (name === 'NotFoundError' || name === 'OverconstrainedError') return 'Nenhuma câmera encontrada neste aparelho.';
    if (name === 'NotReadableError' || name === 'AbortError') return 'A câmera está em uso por outro programa.';
    return 'Não consegui abrir a câmera.';
  }

  root.createJarvisCamera = function (api) {
    const media = navigator.mediaDevices;
    const el = (tag, text, parent, cls) => { const n = document.createElement(tag); if (text) n.textContent = text; if (cls) n.className = cls; if (parent) parent.append(n); return n; };
    let session = 0, stream = null, view = null;

    function toPhoto(source, width, height) {
      const size = fit(width, height), canvas = document.createElement('canvas');
      canvas.width = size.width; canvas.height = size.height;
      canvas.getContext('2d').drawImage(source, 0, 0, size.width, size.height);
      return { name: `foto-${Date.now()}.jpg`, url: canvas.toDataURL('image/jpeg', QUALITY) };
    }
    function stop() { if (stream) for (const track of stream.getTracks()) track.stop(); stream = null; }
    function close() {
      session++; stop();
      if (!view) return;
      document.removeEventListener('keydown', view.onKey, true); document.removeEventListener('visibilitychange', view.onHide);
      view.root.remove(); view = null;
      if (api.onClose) api.onClose();
    }
    async function start(deviceId) {
      const mine = ++session; stop(); view.shoot.disabled = true; view.note.textContent = 'Abrindo a câmera…';
      let next;
      try {
        if (!media || !media.getUserMedia) throw Object.assign(new Error('sem suporte'), { name: 'SecurityError' });
        next = await media.getUserMedia({ audio: false, video: Object.assign({ width: { ideal: 1920 }, height: { ideal: 1080 } }, deviceId ? { deviceId: { exact: deviceId } } : { facingMode: 'environment' }) });
      } catch (error) { if (mine === session && view) view.note.textContent = failure(error); return; }
      // Fechado (ou trocado) enquanto o sistema perguntava: a câmera não pode ficar ligada sem tela.
      if (mine !== session || !view) { for (const track of next.getTracks()) track.stop(); return; }
      stream = next; view.video.srcObject = next; view.note.textContent = '';
      try { await view.video.play(); } catch (_) { /* a prévia começa no próximo quadro */ }
      if (mine !== session || !view) return;
      view.shoot.disabled = false; view.shoot.focus();
      let cameras = [];
      try { cameras = (await media.enumerateDevices()).filter((d) => d.kind === 'videoinput'); } catch (_) { /* sem lista, sem troca */ }
      if (mine !== session || !view) return;
      const current = next.getVideoTracks()[0], id = current && current.getSettings ? current.getSettings().deviceId : '';
      view.swap.classList.toggle('hidden', cameras.length < 2);
      view.swap.onclick = () => { const i = cameras.findIndex((d) => d.deviceId === id); void start(cameras[(i + 1) % cameras.length].deviceId); };
    }
    function openPreview() {
      if (view) return;
      const box = el('div', '', document.body, 'modal'); box.setAttribute('role', 'dialog'); box.setAttribute('aria-modal', 'true'); box.setAttribute('aria-label', 'Tirar foto');
      const card = el('div', '', box, 'card'); card.style.cssText = 'max-width:720px;width:min(720px,94vw)';
      el('b', 'Tirar foto', card);
      const video = el('video', '', card); video.muted = true; video.playsInline = true; video.style.cssText = 'display:block;width:100%;max-height:60vh;margin:10px 0;border-radius:10px;background:#000;object-fit:contain';
      const note = el('div', '', card, 'mut'); note.setAttribute('role', 'status'); note.style.cssText = 'font-size:12.5px;min-height:18px';
      const row = el('div', '', card, 'row'); row.style.justifyContent = 'flex-end';
      const swap = el('button', 'Trocar câmera', row, 'ghost hidden'), cancel = el('button', 'Cancelar', row, 'ghost'), shoot = el('button', '📷 Tirar foto', row);
      for (const b of [swap, cancel, shoot]) b.type = 'button';
      cancel.onclick = close; box.onclick = (e) => { if (e.target === box) close(); };
      shoot.onclick = () => { if (!stream || !video.videoWidth) return; const photo = toPhoto(video, video.videoWidth, video.videoHeight); close(); api.onPhoto(photo); };
      view = { root: box, video, note, swap, shoot, onKey: (e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); } }, onHide: () => { if (document.hidden) close(); } };
      document.addEventListener('keydown', view.onKey, true); document.addEventListener('visibilitychange', view.onHide);
      cancel.focus(); void start('');
    }
    function openDevice() {
      const input = el('input'); input.type = 'file'; input.accept = 'image/*'; input.setAttribute('capture', 'environment'); input.style.display = 'none';
      document.body.append(input); // alguns WebViews ignoram o clique num input fora da página
      const done = () => input.remove();
      input.addEventListener('cancel', done);
      input.onchange = async () => {
        const file = input.files && input.files[0]; done(); if (!file) return;
        try {
          const bitmap = await createImageBitmap(file), photo = toPhoto(bitmap, bitmap.width, bitmap.height);
          if (bitmap.close) bitmap.close();
          api.onPhoto(photo);
        } catch (_) { api.onFile(file); } // formato que o navegador não abre: vai como veio
      };
      input.click();
    }
    return {
      open() {
        const cap = root.Capacitor, native = cap && cap.isNativePlatform && cap.isNativePlatform() ? String(cap.getPlatform && cap.getPlatform() || 'android') : '';
        const touch = !!(root.matchMedia && root.matchMedia('(hover: none) and (pointer: coarse)').matches);
        if (captureMode({ native, touch }) === 'device') openDevice(); else openPreview();
      },
      close,
    };
  };
  root.createJarvisCamera.fit = fit;
  root.createJarvisCamera.captureMode = captureMode;
})(typeof window === 'undefined' ? globalThis : window);
