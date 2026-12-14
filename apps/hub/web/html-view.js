// Visualizador de página HTML do painel de arquivos (2026-12-14).
// Um relatório .html aberto pelo 🌐 no celular chegava como VÍDEO do Chrome da máquina: lento, sem
// layout de celular e sem pinça. Aqui o arquivo é lido pelo canal normal (readfile) e desenhado pelo
// PRÓPRIO navegador do aparelho, num iframe isolado:
//   - sandbox="allow-same-origin" SEM allow-scripts: nenhum script do arquivo roda (nem onerror=…),
//     formulário não envia, popup não abre, a página não navega o app. O allow-same-origin existe só
//     para o app alcançar o documento e cuidar de zoom e links — sem allow-scripts isso não dá ao
//     arquivo nenhum poder (a combinação perigosa é allow-scripts + allow-same-origin).
//   - Nenhum acesso à rede: além da CSP do app (herdada pelo srcdoc), a página ganha uma CSP própria
//     (withLockdown) — imagem/CSS/fonte de fora e caminho relativo não carregam; só o que vem embutido.
//   - Gráfico/tabela feitos para A4 encaixam na largura da tela (fitToWidth) sem estourar o corpo.
//   - Zoom é CSS `zoom` no documento (o texto refaz a quebra de linha, como o "ajustar texto" do
//     celular). Pinça com dois dedos, Ctrl+roda no computador e os botões A−/A+ do painel.
//     Não depende do zoom nativo do WebView (o app Capacitor nasce com zoom desligado).
(function(root){
  'use strict';
  const ZOOM_MIN=0.5, ZOOM_MAX=4;
  const ZOOM_STEPS=[0.5,0.67,0.8,0.9,1,1.1,1.25,1.5,1.75,2,2.5,3,4];

  function isHtmlName(name){ return /\.(html?|xhtml)$/i.test(String(name||'').split(/[?#]/)[0]); }

  /** `file:///C:/a%20b/x.html?q#h` → `C:/a b/x.html`; `file:///home/x.html` → `/home/x.html`;
   *  `file://servidor/pasta/x.html` → `//servidor/pasta/x.html`. Qualquer outro esquema → null. */
  function fileUrlToPath(raw){
    const s=String(raw||'').trim();
    if(!/^file:/i.test(s))return null;
    let u; try{ u=new URL(s); }catch(e){ return null; }
    if(u.protocol!=='file:')return null;
    let p=u.pathname||'';
    try{ p=decodeURIComponent(p); }catch(e){ /* % solto: fica como veio */ }
    p=p.replace(/\\/g,'/');
    if(/^\/[A-Za-z]:(\/|$)/.test(p))p=p.slice(1);
    const host=u.hostname&&u.hostname.toLowerCase()!=='localhost'?u.hostname:'';
    if(host)p='//'+host+(p.startsWith('/')?p:'/'+p);
    return p&&p!=='/'?p:null;
  }
  function isLocalHtmlUrl(raw){ const p=fileUrlToPath(raw); return !!p&&isHtmlName(p); }

  /** O que fazer com um link clicado dentro da página. */
  function classifyLink(href){
    const h=String(href||'').trim();
    if(!h)return 'none';
    if(h[0]==='#')return 'hash';
    if(/^(https?:|mailto:|tel:)/i.test(h)||/^\/\//.test(h))return 'external';
    if(/^file:/i.test(h))return 'file';
    if(/^[A-Za-z]:[\\/]/.test(h))return 'relative'; // C:\… ou C:/… (caminho absoluto do Windows)
    if(/^[a-z][a-z0-9+.-]*:/i.test(h))return 'blocked'; // javascript:, data:, about:, chrome:…
    return 'relative';
  }

  /** Link relativo da página → caminho na máquina, a partir da pasta do arquivo aberto. */
  function resolvePath(basePath,href){
    let rel=String(href||'').split(/[?#]/)[0];
    try{ rel=decodeURIComponent(rel); }catch(e){ /* mantém */ }
    rel=rel.replace(/\\/g,'/');
    if(!rel)return null;
    const base=String(basePath||'').replace(/\\/g,'/');
    let full;
    if(/^[A-Za-z]:\//.test(rel)||rel[0]==='/')full=rel;
    else { const cut=base.lastIndexOf('/'); if(cut<0)return null; full=base.slice(0,cut+1)+rel; }
    const m=/^([A-Za-z]:|\/\/[^/]+|)(\/?)(.*)$/.exec(full);
    const prefix=m[1]+m[2], out=[];
    for(const seg of m[3].split('/')){
      if(!seg||seg==='.')continue;
      if(seg==='..'){ if(out.length)out.pop(); continue; }
      out.push(seg);
    }
    return out.length?prefix+out.join('/'):null;
  }

  function clampZoom(z){ const n=Number(z); if(!Number.isFinite(n)||n<=0)return 1; return Math.min(ZOOM_MAX,Math.max(ZOOM_MIN,Math.round(n*100)/100)); }
  function stepZoom(z,dir){
    const cur=clampZoom(z);
    if(dir>0){ for(const s of ZOOM_STEPS)if(s>cur+0.001)return s; return ZOOM_MAX; }
    for(let i=ZOOM_STEPS.length-1;i>=0;i--)if(ZOOM_STEPS[i]<cur-0.001)return ZOOM_STEPS[i];
    return ZOOM_MIN;
  }

  // "Caber na tela": relatório pensado para A4/desktop traz gráfico SVG de 720px e tabela larga, e o
  // corpo INTEIRO rolava de lado no celular. Imagem e SVG (com proporção conhecida) ganham
  // max-width:100% — o que já cabe não muda; tabela/pre que estoura ganha rolagem lateral PRÓPRIA, e o
  // texto ao redor continua quebrando na largura da tela. Reaplicado a cada zoom (é barato e idempotente).
  function fitToWidth(d){
    if(!d||!d.body)return;
    // só mexe no que estoura AGORA (comparação no mesmo espaço de coordenadas, com ou sem zoom): imagem
    // que cabe fica intocada — `height:auto` num avatar 40×40 com object-fit o deformaria
    const right=d.documentElement.getBoundingClientRect().right+1;
    for(const el of d.body.querySelectorAll('img,video,svg')){
      if(el.ownerSVGElement||el.style.maxWidth==='100%')continue; // svg aninhado acompanha o de fora; já tratado
      if(el.getBoundingClientRect().right<=right)continue;
      if(el.tagName.toLowerCase()==='svg'&&!el.getAttribute('viewBox')){
        const w=parseFloat(el.getAttribute('width')), h=parseFloat(el.getAttribute('height'));
        if(!(w>0&&h>0)||!/^\s*[\d.]+(px)?\s*$/.test(el.getAttribute('width')||'')||!/^\s*[\d.]+(px)?\s*$/.test(el.getAttribute('height')||''))continue;
        el.setAttribute('viewBox','0 0 '+w+' '+h); // mesmo tamanho na escala 1: só passa a poder encolher
      }
      el.style.maxWidth='100%'; el.style.height='auto';
    }
    for(const el of d.body.querySelectorAll('table,pre')){
      const parent=el.parentElement;
      if(!parent||parent.hasAttribute('data-jv-fit')||el.closest('[data-jv-fit]'))continue;
      // largura ÚTIL do pai (clientWidth inclui o padding: tabela num cartão com padding passava "cabendo")
      const cs=(d.defaultView||root).getComputedStyle(parent);
      const room=parent.clientWidth-(parseFloat(cs.paddingLeft)||0)-(parseFloat(cs.paddingRight)||0);
      if(el.offsetWidth<=room+1)continue;
      const wrap=d.createElement('div');
      wrap.setAttribute('data-jv-fit','');
      wrap.style.cssText='overflow-x:auto;max-width:100%;-webkit-overflow-scrolling:touch';
      parent.insertBefore(wrap,el); wrap.appendChild(el);
    }
  }

  // CSP PRÓPRIA da página, somada à do app (que o srcdoc herda): nenhum acesso à rede. Sem ela, um
  // caminho relativo (<img src="x">) virava GET ao próprio Hub. Estilo inline e data: continuam — é
  // assim que relatório gerado embute CSS, gráfico e fonte. Vai logo depois do doctype: antes dele a
  // página cairia em modo quirks.
  // Junto, o mínimo de "caber na tela" que só CSS resolve: identificador longo sem espaço (ex.:
  // `handleAtendasDeskTicket` numa grade `118px 1fr`) fixava a largura mínima da coluna e empurrava o
  // corpo de lado. `anywhere` só quebra a palavra que sozinha não cabe; tabela/pre ficam de fora (têm
  // rolagem própria, ver fitToWidth). Vem ANTES do CSS da página: qualquer regra dela vence esta.
  const LOCKDOWN='<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; img-src data:; font-src data:; media-src data:">'+
    '<style>html{overflow-wrap:anywhere}table,pre{overflow-wrap:normal}</style>';
  function withLockdown(html){
    const s=String(html==null?'':html);
    const m=/^\s*(?:<!--[\s\S]*?-->\s*)*<!doctype[^>]*>/i.exec(s);
    return m?s.slice(0,m[0].length)+LOCKDOWN+s.slice(m[0].length):LOCKDOWN+s;
  }

  /**
   * Desenha `html` dentro de `container`. opts: zoom, scrollRatio (0..1, para recarga sem perder o
   * ponto de leitura), basePath (caminho do arquivo, para links relativos), title,
   * onZoom(z) (fim de pinça/Ctrl+roda), onExternal(url), onOpenPath(path).
   */
  function mount(container,html,opts){
    opts=opts||{};
    const doc=container.ownerDocument||document;
    const frame=doc.createElement('iframe');
    frame.setAttribute('sandbox','allow-same-origin');
    frame.setAttribute('referrerpolicy','no-referrer');
    frame.className='htmlview-frame';
    frame.title=opts.title||'Página';
    let zoom=clampZoom(opts.zoom||1), pendingRatio=Math.min(1,Math.max(0,Number(opts.scrollRatio)||0));
    let inner=null, pinch=null, raf=0, nextZoom=zoom, wheelT=0, dead=false;
    const win=doc.defaultView||root;

    function scroller(){ return inner&&(inner.scrollingElement||inner.documentElement)||null; }
    function ratio(){ const s=scroller(); if(!s)return pendingRatio; const max=s.scrollHeight-s.clientHeight; return max>0?Math.min(1,Math.max(0,s.scrollTop/max)):0; }
    function applyZoom(z,keepRatio){
      zoom=clampZoom(z);
      if(!inner||!inner.documentElement)return zoom;
      const r=keepRatio==null?ratio():keepRatio;
      inner.documentElement.style.zoom=zoom===1?'':String(zoom);
      try{ fitToWidth(inner); }catch(e){ /* página estranha não derruba o visualizador */ }
      const s=scroller(); if(s){ const max=s.scrollHeight-s.clientHeight; s.scrollTop=max>0?Math.round(r*max):0; }
      return zoom;
    }
    function notifyZoom(){ if(!dead&&typeof opts.onZoom==='function')opts.onZoom(zoom); }
    function schedule(keepRatio){ if(raf)return; raf=(win.requestAnimationFrame||setTimeout)(()=>{ raf=0; applyZoom(nextZoom,keepRatio); }); }
    function dist(t){ return Math.hypot(t[0].clientX-t[1].clientX,t[0].clientY-t[1].clientY)||1; }
    function onTouchStart(e){ if(e.touches&&e.touches.length===2)pinch={d0:dist(e.touches),z0:zoom,r:ratio()}; }
    function onTouchMove(e){ if(!pinch||!e.touches||e.touches.length!==2)return; e.preventDefault(); nextZoom=clampZoom(pinch.z0*dist(e.touches)/pinch.d0); schedule(pinch.r); }
    function onTouchEnd(e){ if(pinch&&(!e.touches||e.touches.length<2)){ const r=pinch.r; pinch=null; if(raf){ (win.cancelAnimationFrame||clearTimeout)(raf); raf=0; } applyZoom(nextZoom,r); notifyZoom(); } }
    function onWheel(e){ if(!e.ctrlKey)return; e.preventDefault(); nextZoom=clampZoom(nextZoom*Math.exp(-(Number(e.deltaY)||0)*0.01)); /* nextZoom: acumula os giros do mesmo quadro */ schedule(); clearTimeout(wheelT); wheelT=setTimeout(notifyZoom,250); }
    function onClick(e){
      const a=e.target&&e.target.closest?e.target.closest('a[href],area[href]'):null;
      if(!a)return;
      e.preventDefault();
      const href=a.getAttribute('href')||'', kind=classifyLink(href);
      if(kind==='hash'){
        let id=href.slice(1); try{ id=decodeURIComponent(id); }catch(x){}
        const t=id?(inner.getElementById(id)||inner.getElementsByName(id)[0]):null;
        if(t&&t.scrollIntoView)t.scrollIntoView(); else if(!id){ const s=scroller(); if(s)s.scrollTop=0; }
        return;
      }
      if(kind==='external'){ if(typeof opts.onExternal==='function')opts.onExternal(/^\/\//.test(href)?'https:'+href:href); return; }
      const path=kind==='file'?fileUrlToPath(href):kind==='relative'?resolvePath(opts.basePath,href):null;
      if(path&&typeof opts.onOpenPath==='function')opts.onOpenPath(path);
    }
    function attach(){
      try{ inner=frame.contentDocument; }catch(e){ inner=null; }
      if(!inner||dead)return;
      inner.addEventListener('click',onClick);
      inner.addEventListener('touchstart',onTouchStart,{passive:true});
      inner.addEventListener('touchmove',onTouchMove,{passive:false});
      inner.addEventListener('touchend',onTouchEnd);
      inner.addEventListener('touchcancel',onTouchEnd);
      inner.addEventListener('wheel',onWheel,{passive:false});
      applyZoom(zoom,pendingRatio);
    }
    frame.addEventListener('load',attach);
    frame.srcdoc=withLockdown(html);
    container.appendChild(frame);
    return {
      frame,
      zoom:()=>zoom,
      setZoom:(z)=>{ nextZoom=clampZoom(z); return applyZoom(nextZoom); },
      scrollRatio:ratio,
      destroy(){ dead=true; clearTimeout(wheelT); if(raf){ (win.cancelAnimationFrame||clearTimeout)(raf); raf=0; } try{ frame.removeEventListener('load',attach); }catch(e){} if(frame.parentNode)frame.parentNode.removeChild(frame); inner=null; },
    };
  }

  const api={isHtmlName,fileUrlToPath,isLocalHtmlUrl,classifyLink,resolvePath,clampZoom,stepZoom,fitToWidth,withLockdown,mount,ZOOM_MIN,ZOOM_MAX};
  if(typeof module==='object'&&module.exports)module.exports=api;else root.JarvisHtmlView=api;
})(typeof globalThis==='object'?globalThis:this);
