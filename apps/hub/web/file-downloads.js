(function(root){
  'use strict';
  const extensions=new Set('apk aab ipa exe msi msix appx dmg pkg deb rpm zip tar gz tgz bz2 xz zst 7z rar jar war pdf doc docx xls xlsx ppt pptx odt ods odp epub mobi mp3 mp4 m4a m4v wav ogg flac aac avi mov mkv webm png jpg jpeg gif webp bmp ico avif tiff tif heic bin dat onnx pt pth safetensors wasm dll so dylib sqlite sqlite3 db iso img'.split(' '));
  function isDownloadPath(path){ return extensions.has(String(path||'').split(/[?#]/)[0].split('.').pop().toLowerCase()); }
  function shouldBypassBrowser(a,inChat){
    const href=a.getAttribute('href')||'';
    return a.hasAttribute('download') || /^\/downloads\//.test(href) ||
      (inChat&&!/^(https?:|mailto:|tel:|#)/i.test(href)) || isDownloadPath(href);
  }
  function create(options){
    const waiting=new Map();
    function request(path,context){
      const reqId='download-'+Date.now().toString(36)+'-'+Math.random().toString(36).slice(2);
      const timer=setTimeout(()=>{waiting.delete(reqId);options.notify('O download demorou demais. Tente novamente.');},35000);
      waiting.set(reqId,timer);
      if(!options.send(Object.assign({},context,{t:'file_download',reqId,path}))){
        clearTimeout(timer);waiting.delete(reqId);options.notify('Conecte ao Hub para baixar o arquivo.');return;
      }
      options.notify('Preparando download…');
    }
    function receive(message){
      if(message.t!=='file_download_ready')return false;
      const timer=waiting.get(message.reqId);if(!timer)return true;
      clearTimeout(timer);waiting.delete(message.reqId);
      if(message.error){options.notify('Não consegui baixar: '+message.error);return true;}
      if(typeof message.url!=='string'||!/^\/downloads\/[a-f0-9]{48}\//.test(message.url)){
        options.notify('O Hub retornou um link de download inválido.');return true;
      }
      const a=options.document.createElement('a');
      a.href=message.url;a.download=message.name||'download';a.rel='noopener noreferrer';
      options.document.body.appendChild(a);a.click();a.remove();
      return true;
    }
    return {request,receive};
  }
  const api={isDownloadPath,shouldBypassBrowser,create};
  if(typeof module==='object'&&module.exports)module.exports=api;else root.JarvisFileDownloads=api;
})(typeof globalThis==='object'?globalThis:this);
