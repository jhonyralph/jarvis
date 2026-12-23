/* Conversation is independent of the project composer and its running agent. */
(function (root) {
  'use strict';
  root.createJarvisConversation = function (api) {
    const el = (tag, text, parent) => { const n = document.createElement(tag); if (text) n.textContent = text; if (parent) parent.append(n); return n; };
    const button = (text, parent, fn) => { const n = el('button', text, parent); n.type = 'button'; n.onclick = fn; return n; };
    const style = el('style'); style.textContent = '.conversation-bar[hidden]{display:none}.conversation-bar{display:flex;gap:8px;align-items:center;flex-wrap:wrap;padding:8px 0}.conversation-bar small{flex:1;min-width:120px}.conversation-dialog{color:var(--text,#eee);background:var(--bg,#161b24);border:1px solid #627086;border-radius:14px;width:min(760px,94vw);max-height:88vh;padding:20px}.conversation-dialog::backdrop{background:#0009}.conversation-dialog header,.conversation-actions{display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-bottom:12px}.conversation-dialog header strong{flex:1}.conversation-dialog textarea{width:100%;min-height:70px;box-sizing:border-box;margin:8px 0}.conversation-dialog select{max-width:100%}.conversation-log{max-height:220px;overflow:auto;white-space:pre-wrap}.conversation-log p,.conversation-task{padding:12px;background:#80808012;border-radius:8px;border:1px solid #80808044}.conversation-task p{white-space:pre-wrap;max-height:180px;overflow:auto}.conversation-task small{display:block;overflow-wrap:anywhere;margin:5px 0}.conversation-task{margin-top:10px}.conversation-task [hidden]{display:none}.conversation-dialog button,.conversation-bar button,.conversation-dialog select{min-height:36px}.conversation-dialog [role=status]{min-height:1.5em}.conversation-dialog{box-sizing:border-box;overscroll-behavior:contain}.conversation-dialog textarea{background:#ffffff08;border:1px solid #697386;border-radius:8px;color:inherit;font:inherit;padding:12px;resize:vertical}.conversation-dialog button{background:#ffffff08;border:1px solid #ffffff26;color:inherit;font-size:13px;padding:8px 12px}.conversation-dialog> .conversation-actions>button:first-child{background:#2563eb;border-color:#2563eb}.conversation-dialog summary{cursor:pointer;padding:6px 0;color:#a7bad2}.conversation-dialog details .conversation-actions{margin-top:8px}.conversation-dialog header strong{font-size:15px;min-width:170px}.conversation-dialog header label{white-space:nowrap;font-size:13px}.conversation-task[data-focus=true]{border-color:#6cb7ff}'; document.head.append(style);
    const compactBarStyle = el('style'); compactBarStyle.textContent = '.conversation-bar{display:grid;grid-template-columns:minmax(170px,max-content) minmax(0,1fr) auto auto;gap:8px;align-items:center;min-width:0;padding:5px 0}.conversation-bar select{width:auto;min-width:0;max-width:100%;min-height:32px;padding:5px 8px;border:1px solid #29445e;border-radius:8px;color:inherit;background:#0d1926;font:inherit;font-size:11px}.conversation-bar button{width:34px;min-width:34px;min-height:32px;padding:0;border:1px solid #29445e;border-radius:8px;color:#b9d5ee;background:#102033;font-size:10.5px;white-space:nowrap;cursor:pointer;display:inline-flex;align-items:center;justify-content:center}.conversation-bar button:hover{border-color:#62c8c0;color:#e8fffc;background:#143044}.conversation-bar button:focus-visible,.conversation-bar select:focus-visible,.conversation-listener-status:focus-visible{outline:2px solid #6cb7ff;outline-offset:2px}.conversation-bar button svg,.conversation-listener-status svg{width:17px;height:17px;display:block}.conversation-listener-status{justify-self:end;width:32px;height:32px;box-sizing:border-box;display:inline-flex;align-items:center;justify-content:center;border:1px solid #29445e;border-radius:8px;color:#9aa7b8;background:#0d1926;cursor:help}.conversation-listener-status[data-state=connected]{border-color:#397f7a;color:#73e0d4;background:#102d31}.conversation-listener-status[data-state=waiting]{border-color:#41638a;color:#a6c8ed;background:#102238}.conversation-listener-status[data-state=warning]{border-color:#8b6a37;color:#f6c873;background:#302512}.conversation-listener-status[data-state=offline]{border-color:#75404a;color:#f2a4ad;background:#2b151b}.conversation-listener-status[data-state=disabled],.conversation-listener-status[data-state=unknown]{color:#9aa7b8}.conversation-bar .conversation-ai-button{border-radius:999px}.conversation-bar .conversation-ai-button:hover{border-color:#8aa9ff;color:#eef3ff;background:#1a2c4b}.conversation-bar .conversation-mic-button{width:34px;min-width:34px;padding:0;display:inline-flex;align-items:center;justify-content:center}.conversation-bar .conversation-mic-button.on{border-color:#5eead4!important;color:#071a1c!important;background:#73e0d4!important;box-shadow:0 0 0 3px #5eead433}@media(max-width:760px){.conversation-bar{grid-template-columns:minmax(0,1fr) 34px 34px 34px!important;gap:6px!important;padding:0!important}.conversation-bar select{width:100%;min-height:34px;font-size:11px}.conversation-bar button{width:34px;min-width:34px;min-height:34px}.conversation-listener-status{width:34px;height:34px}}'; document.head.append(compactBarStyle);
    const bar = el('div'); bar.className = 'conversation-bar'; bar.hidden=true; api.host.prepend(bar);
    const mode = el('select', '', bar); mode.setAttribute('aria-label', 'Uso do microfone');
    [['conversation','Conversar com Jarvis'],['dictation','Ditado · transcrever no chat']].forEach(([v,t]) => { const o = el('option',t,mode); o.value=v; });
    const listenerStatus = el('span','',bar); listenerStatus.className='conversation-listener-status'; listenerStatus.setAttribute('role','status'); listenerStatus.tabIndex=0; listenerStatus.innerHTML='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="2.2"></circle><path d="M5.6 8.2a8 8 0 0 0 0 7.6"></path><path d="M18.4 8.2a8 8 0 0 1 0 7.6"></path><path d="M2.8 5.4a12 12 0 0 0 0 13.2"></path><path d="M21.2 5.4a12 12 0 0 1 0 13.2"></path></svg><span class="sr-only"></span>';
    const listenerStatusText=listenerStatus.querySelector('.sr-only');
    const panel = el('dialog','',document.body); panel.className='conversation-dialog'; panel.setAttribute('aria-label','Conversar com Jarvis e acompanhar tarefas');
    const hd=el('header','',panel);Object.assign(hd.style,{position:'sticky',top:'-20px',background:'var(--bg,#161b24)',zIndex:'2'}); el('strong','Conversar com Jarvis',hd); button('Fechar',hd,()=>panel.close());
    const topic=el('p','Nenhuma tarefa selecionada.',panel);
    const log=el('div','',panel); log.className='conversation-log'; log.setAttribute('role','log'); log.setAttribute('aria-live','polite');
    const input=el('textarea','',panel); input.placeholder='Converse, peça um status ou descreva uma nova tarefa.'; input.setAttribute('aria-label','Mensagem para o Jarvis'); input.maxLength=20000;
    const actions=el('div','',panel); actions.className='conversation-actions';
    const extra=el('details','',panel);el('summary','Correção e encerramento',extra);const extraActions=el('div','',extra);extraActions.className='conversation-actions';
    const pending=new Map(); let tasks=[], preferences={seen:{}}, selected=null, connected=false;
    const pageSize=50, cards=new Map();
    let offset=0,total=0,paginated=false,pageVersion='',requestSerial=0,lastListRequest='';
    const compactTask=t=>({...t,title:String(t.title||'').slice(0,240),origin:String(t.origin||'').slice(0,512),summary:String(t.summary||'').slice(0,1200),summaryTruncated:!!t.summaryTruncated||String(t.summary||'').length>1200});
    function requestList(history=false){
      lastListRequest='cvlist'+(++requestSerial);
      api.tx({t:'conversation_list',requestId:lastListRequest,offset,summaryOnly:!panel.open,version:panel.open?pageVersion:undefined,history});
    }
    const note=el('p','',panel); note.setAttribute('role','status');
    function say(text,error){ const p=el('p',text,log); if(error) p.setAttribute('role','alert'); log.scrollTop=log.scrollHeight; }
    function request(text) {
      if(!text.trim()) return;
      const id='cv'+Date.now().toString(36)+Math.random().toString(36).slice(2,10);
      const message={t:'conversation_request',msgId:id,text,sessionId:api.session(),runnerId:api.runner(),speak:api.speak()};
      pending.set(id,message);
      if(!api.tx(message)){ note.textContent='Sem conexão. O texto permanece aqui; será enviado quando a conexão voltar nesta janela.'; return; }
      input.value=''; say('Você: '+text); note.textContent='Enviando pedido…';
    }
    button('Conversar',actions,()=>request(input.value));
    button('Criar tarefa',actions,()=>{if(input.value.trim())request('Nova tarefa: '+input.value);});
    button('Corrigir tarefa selecionada',extraActions,()=>{ if(!selected){note.textContent='Selecione uma tarefa primeiro.';return;} if(input.value.trim())request('Correção: '+input.value); });
    button('Falar',actions,()=>{mode.value='conversation';if(api.realtimeToggle)void api.realtimeToggle();else api.record();});
    button('Parar áudio',actions,()=>{api.stop();request('Pare de falar');});
    button('Cancelar tarefa selecionada',extraActions,()=>{if(!selected){note.textContent='Selecione uma tarefa primeiro.';return;} request('Cancele esta tarefa');});
    button('Encerrar conversa',extraActions,()=>{api.stop();request('Encerre a conversa');});
    input.addEventListener('keydown',e=>{if(e.key==='Enter'&&(e.ctrlKey||e.metaKey)){e.preventDefault();request(input.value);}});
    const inboxHeader=el('header','',panel); el('strong','Tarefas e resultados',inboxHeader);
    button('Resumo ao voltar',inboxHeader,()=>request('Voltei'));
    const quietLabel=el('label','',inboxHeader),quiet=el('input','',quietLabel);quiet.type='checkbox';quietLabel.append(' Não interromper');quiet.onchange=()=>api.tx({t:'conversation_preferences',quiet:quiet.checked});
    const list=el('div','',panel);
    const pager=el('div','',panel);pager.className='conversation-actions';
    const previous=button('Página anterior',pager,()=>changePage(-1));
    const pageLabel=el('small','',pager);pageLabel.setAttribute('role','status');
    const next=button('Próxima página',pager,()=>changePage(1));
    function changePage(direction){offset=Math.max(0,offset+direction*pageSize);pageVersion='';if(paginated)requestList();else render();}
    panel.addEventListener('close',()=>{list.replaceChildren();cards.clear();pageVersion='';requestList();});
    const stateLabels={queued:'Na fila',accepted:'Registrado',dispatched:'Encaminhado',running:'Em andamento',waiting_input:'Aguardando você',succeeded:'Concluído',failed:'Falhou',cancelled:'Cancelado',interrupted:'Interrompido — revisar',orphaned:'Interrompido',unknown:'Estado não confirmado',handled:'Respondido',transcription_failed:'Fala preservada — transcrição pendente'};
    function setText(node,text){if(node.textContent!==text)node.textContent=text;}
    function createCard(task){
      const card={task,el:el('article')};card.el.className='conversation-task';
      card.title=el('strong','',card.el);card.state=el('small','',card.el);card.origin=el('small','',card.el);
      card.summary=el('p','',card.el);card.truncated=el('small','Prévia do resultado. Abra o histórico para consultar o conteúdo completo.',card.el);
      card.interrupted=el('p','A execução não foi confirmada após a queda. Revise o histórico antes de criar um novo pedido.',card.el);
      const row=el('div','',card.el);row.className='conversation-actions';
      card.retry=button('Tentar transcrever novamente',row,()=>{const t=card.task;api.open(t.sessionId,t.runnerId);api.tx({t:'voice_retry',vtid:t.voiceId});});
      button('Selecionar',row,()=>api.tx({t:'conversation_preferences',taskId:card.task.id}));
      card.open=button('Abrir histórico e arquivos',row,()=>{const t=card.task;api.tx({t:'conversation_preferences',seenId:t.id});panel.close();api.open(t.sessionId,t.runnerId);});
      button('Guardar decisão / responsabilidade',row,()=>memory(card.task));
      return card;
    }
    function render(){
      if(!panel.open)return;
      setText(topic,selected?'Tarefa em foco: '+selected.title+' · '+(stateLabels[selected.state]||selected.state):'Conversa livre. Selecione uma tarefa para consultar, corrigir ou cancelar.');
      quiet.checked=!!preferences.quiet;
      const visible=tasks.filter(t=>t.state!=='handled');
      if(!paginated){total=visible.length;offset=Math.min(offset,Math.max(0,Math.ceil(total/pageSize)-1)*pageSize);}
      const page=paginated?visible.slice(0,pageSize):visible.slice(offset,offset+pageSize),keep=new Set(page.map(t=>t.id));
      const active=document.activeElement;
      for(const [id,card] of cards)if(!keep.has(id)){card.el.remove();cards.delete(id);}
      for(const empty of list.querySelectorAll(':scope > p'))empty.remove();
      if(!page.length)el('p',total?'Carregando tarefas…':'Nenhuma tarefa registrada. Você pode criar uma acima.',list);
      let position=list.firstElementChild;
      for(const task of page){
        let card=cards.get(task.id);if(!card){card=createCard(task);cards.set(task.id,card);}card.task=task;
        const focus=String(selected?.id===task.id);if(card.el.dataset.focus!==focus)card.el.dataset.focus=focus;
        setText(card.title,task.title);setText(card.state,(stateLabels[task.state]||task.state)+' · '+new Date(task.updatedAt).toLocaleString());
        setText(card.origin,'Origem: '+task.origin+' · '+task.runnerId);setText(card.summary,task.summary||'');
        card.summary.hidden=!task.summary;card.truncated.hidden=!task.summaryTruncated;card.interrupted.hidden=task.state!=='interrupted';card.retry.hidden=!task.voiceId;
        setText(card.open,task.needsInput?'Revisar decisão e histórico':'Abrir histórico e arquivos');
        if(card.el!==position)list.insertBefore(card.el,position);position=card.el.nextElementSibling;
      }
      if(active&&panel.contains(active)&&document.activeElement!==active)active.focus({preventScroll:true});
      else if(active&&!active.isConnected)input.focus({preventScroll:true});
      previous.disabled=offset===0;next.disabled=offset+pageSize>=total;
      setText(pageLabel,total?(offset+1)+'–'+Math.min(offset+pageSize,total)+' de '+total+' tarefas':'0 tarefas');
    }
    function memory(task){
      const d=el('dialog','',document.body);d.className='conversation-dialog';d.setAttribute('aria-label','Guardar informação com origem');el('strong','Guardar com a fonte: '+task.title,d);
      const kind=el('select','',d);kind.setAttribute('aria-label','Tipo de informação');[['decision','Decisão'],['responsibility','Responsabilidade']].forEach(([v,t])=>{const o=el('option',t,kind);o.value=v;});
      const value=el('textarea','',d);value.maxLength=500;value.setAttribute('aria-label','Decisão ou responsabilidade');el('p','Guardar novamente o mesmo tipo nesta tarefa corrige a anotação anterior. Você pode revisar e excluir em Contexto pessoal.',d);
      button('Guardar',d,()=>{if(!value.value.trim())return;api.tx({t:'conversation_memory',taskId:task.id,kind:kind.value,value:value.value});d.close();});button('Cancelar',d,()=>d.close());d.onclose=()=>d.remove();d.showModal();value.focus();
    }
    let historySession,historyRunner;
    button('Histórico completo da conversa',inboxHeader,()=>{if(historySession){panel.close();api.open(historySession,historyRunner);}});
    function open(){ mode.value='conversation';if(!panel.open)panel.showModal();render();requestList(true);input.focus(); }
    const conversationBarButton=button('',bar,open); conversationBarButton.className='conversation-ai-button'; conversationBarButton.innerHTML='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 6.5h14v9.5H10l-5 3v-3H5z"></path><path d="M12 6.5V4"></path><circle cx="12" cy="3" r="1" fill="currentColor" stroke="none"></circle><circle cx="9.5" cy="10.5" r=".8" fill="currentColor" stroke="none"></circle><circle cx="14.5" cy="10.5" r=".8" fill="currentColor" stroke="none"></circle><path d="M9 13.5c1.8 1.2 4.2 1.2 6 0"></path></svg>'; conversationBarButton.setAttribute('aria-label','Conversa com a IA'); conversationBarButton.title='Abrir conversa com a IA e acompanhar resultados';
    const micButton=document.getElementById('mic');
    if(micButton){
      micButton.classList.add('conversation-mic-button');
      micButton.classList.remove('hidden');
      micButton.setAttribute('aria-label','Falar agora');
      micButton.title='Iniciar ou parar a conversa por voz';
      bar.append(micButton);
    }
    function setListenerStatus(state,label,detail){ listenerStatus.dataset.state=state; listenerStatus.title=detail; listenerStatus.setAttribute('aria-label',detail); if(listenerStatusText)listenerStatusText.textContent=label+'. '+detail; }
    setListenerStatus('unknown','Status pendente','Aguardando conexão com o Hub.');
    let lastWakeMessage=null;
    function renderListenerStatus(message){
      lastWakeMessage=message||null;
      const s=message?.listener||{},enabled=message?.enabled!==false,online=Number(s.online??s.connected??0)>0,active=Number(s.active??s.connected??0)>0,mic=String(s.mic||'unknown');
      const detailParts=[];
      if(!enabled) { setListenerStatus('disabled','Escuta desativada','Escuta contínua desativada nas configurações.'); return; }
      let state='offline',label='Listener desconectado';
      if(online&&!active){state='waiting';label='Listener conectado';}
      else if(online&&mic==='error'){state='warning';label='Microfone indisponível';}
      else if(online&&mic==='silent'){state='warning';label='Microfone sem sinal';}
      else if(online&&active){state='connected';label=mic==='ok'?'Listener ativo':'Listener conectado';}
      detailParts.push(label);
      if(online&&active&&mic==='error')detailParts.push('o microfone escolhido falhou');
      else if(online&&active&&mic==='silent')detailParts.push('o microfone escolhido está sem sinal');
      else if(!online)detailParts.push('aguardando reconexão');
      else if(!active)detailParts.push('aguardando captura');
      detailParts.push('mic '+mic);
      if(s.device)detailParts.push(String(s.device));
      if(s.output?.error)detailParts.push('saída com erro');
      if(s.delivery?.error)detailParts.push('armazenamento com erro: '+s.delivery.error);
      if(s.delivery?.pending)detailParts.push(String(s.delivery.pending)+' envio(s) pendente(s)');
      setListenerStatus(state,label,detailParts.join(' · '));
    }
    function renderHubStatus(){
      connected=api.online();
      if(!connected){lastWakeMessage=null;setListenerStatus('offline','Hub desconectado','Hub desconectado — aguardando reconexão.');}
      else if(lastWakeMessage)renderListenerStatus(lastWakeMessage);
      else setListenerStatus('unknown','Status pendente','Hub conectado; aguardando o status do listener.');
    }
    function poll(){if(document.hidden)return;renderHubStatus();if(connected){requestList();for(const m of pending.values()){if(m.runnerId===api.runner())api.tx(m);else note.textContent='Há um pedido ainda não confirmado em outra máquina. Volte à máquina de origem para reenviar.';}}}
    const timer=setInterval(poll,10000);window.addEventListener('pagehide',()=>clearInterval(timer),{once:true});
    return { mode:()=>mode.value, open,
      handle(m){
        if(m.t==='authed'||m.t==='version'){pageVersion='';requestList();}
        if(m.t==='wake_state'){renderListenerStatus(m);return false;}
        if(m.t==='voice_dictation'){api.dictate(m.text,m.sessionId,m.runnerId);return true;}
        if(m.t==='conversation_ack'){pending.delete(m.requestId);note.textContent='Pedido registrado.';return true;}
        if(m.t==='conversation_busy'){note.textContent=m.message;return true;}
        if(m.t==='conversation_reply'){pending.delete(m.requestId);say('Jarvis: '+m.text,m.error);note.textContent=m.error?'Pedido precisa de atenção.':'Resposta disponível.';return true;}
        if(m.t==='conversation_stopped'){api.stop();if(m.ended){mode.value='dictation';note.textContent='Conversa encerrada. As tarefas continuam.';}return true;}
        if(m.t==='conversation_memory_result'){note.textContent=m.message;return true;}
        if(m.t==='conversation_inbox'){
          bar.hidden=false;
          const updateCount=Number.isFinite(m.updateCount)?m.updateCount:(m.updates?.length||0);
          if(updateCount&&!m.preferences?.quiet)api.notify(updateCount+' atualização(ões) em Tarefas e resultados.',open);
          if(m.requestId&&m.requestId!==lastListRequest)return true;
          preferences=m.preferences||{seen:{}};
          if(Array.isArray(m.tasks))tasks=m.tasks.map(compactTask);
          paginated=Number.isFinite(m.total)&&Number.isFinite(m.limit);
          if(paginated){total=m.total;offset=m.offset||0;selected=m.selected?compactTask(m.selected):null;}
          else selected=tasks.find(t=>preferences.task&&t.runnerId===preferences.task.runnerId&&t.sessionId===preferences.task.sessionId&&(!preferences.task.turnId||t.turnId===preferences.task.turnId));
          if(!m.summaryOnly&&m.version)pageVersion=m.version;
          if(panel.open&&Array.isArray(m.history)){historySession=m.historySession;historyRunner=m.historyRunner;log.replaceChildren();for(const item of m.history)say((item.role==='user'?'Você: ':'Jarvis: ')+item.text);}
          if(!m.unchanged&&!m.summaryOnly)render();
          return true;
        }
        return false;
      }
    };
  };
  root.installJarvisVoiceDiagnostics = function(api){
    const panel=document.querySelector('[data-panel="voz"]');if(!panel)return;
    const el=(tag,text,parent)=>{const n=document.createElement(tag);if(text)n.textContent=text;if(parent)parent.append(n);return n;};
    const box=el('section');box.className='voice-diagnostics';panel.prepend(box);
    el('h3','Teste sua voz',box);
    el('p','Escolha os dispositivos deste aparelho e faça um teste rápido. O listener contínuo (PC ou Android) tem uma configuração separada logo abaixo.',box);
    const status=el('p','A captura só começa quando você tocar em Testar microfone.',box);status.className='voice-diagnostics-status';status.setAttribute('role','status');
    const deviceGrid=el('div','',box);deviceGrid.className='voice-device-grid';
    const inputCard=el('div','',deviceGrid);inputCard.className='voice-device-card';
    const inputLabel=el('label','',inputCard);el('span','Microfone deste aparelho',inputLabel);const input=el('select','',inputLabel);input.setAttribute('aria-label','Microfone deste aparelho');const inputMeta=el('span','',inputCard);inputMeta.className='voice-device-meta';
    const outputCard=el('div','',deviceGrid);outputCard.className='voice-device-card';
    const outputLabel=el('label','',outputCard);el('span','Saída deste aparelho',outputLabel);const output=el('select','',outputLabel);output.setAttribute('aria-label','Saída deste aparelho');const outputMeta=el('span','',outputCard);outputMeta.className='voice-device-meta';
    const normalizeLabel=(value)=>String(value||'').replace(/^\s*(?:default|padrão|padrao|communications|comunicações|comunicacoes)\s*[-:]\s*/i,'').replace(/\s+/g,' ').trim();
    const deviceRows=(devices,kind)=>{
      const rows=[],byKey=new Map();
      for(const device of Array.isArray(devices)?devices:[]){
        const raw=normalizeLabel(device.label||device.name);const value=String(device.deviceId||device.id||device.name||raw||'');const aliases=[value,device.name].filter(Boolean).map(String);
        if(!raw&&!value)continue;
        const label=raw||'Dispositivo de áudio';const key=`${kind}:${raw?label.toLocaleLowerCase():value}`;let row=byKey.get(key);
        if(!row){row={label,value,ids:new Set(aliases)};byKey.set(key,row);rows.push(row);}else for(const alias of aliases)row.ids.add(alias);
      }
      return rows;
    };
    const fill=(select,devices,selected,kind,meta)=>{
      const rows=deviceRows(devices,kind), wanted=String(selected||'');select.replaceChildren();const def=el('option','Padrão do sistema',select);def.value='';
      for(const row of rows){const o=el('option',row.label,select);o.value=row.ids.has(wanted)?wanted:row.value;}
      const chosen=rows.find(row=>row.ids.has(wanted));
      if(wanted&&!chosen){const missing=el('option',wanted+' — salvo, mas indisponível',select);missing.value=wanted;missing.disabled=true;select.value=wanted;}
      else select.value=chosen?(chosen.ids.has(wanted)?wanted:chosen.value):'';
      if(meta)meta.textContent=rows.length?`${rows.length} ${rows.length===1?'opção':'opções'} encontrada${rows.length===1?'':'s'} · nomes repetidos agrupados`:'Nenhum dispositivo compatível encontrado';
      return rows;
    };
    async function refresh(){try{const ds=await navigator.mediaDevices.enumerateDevices();fill(input,ds.filter(d=>d.kind==='audioinput'),api.cfg.inputDevice,'audioinput',inputMeta);fill(output,ds.filter(d=>d.kind==='audiooutput'),api.cfg.outputDevice,'audiooutput',outputMeta);output.disabled=typeof HTMLMediaElement.prototype.setSinkId!=='function';if(output.disabled)output.title='Este navegador usa a saída escolhida nas configurações do sistema.';}catch(e){status.textContent='Não consegui listar os dispositivos: '+e.message;}}
    input.onchange=()=>{api.cfg.inputDevice=input.value;api.save();};output.onchange=()=>{api.cfg.outputDevice=output.value;api.save();};
    const testActions=el('div','',box);testActions.className='voice-test-actions';
    const mic=el('button','Testar microfone por 2 segundos',testActions);mic.type='button';
    mic.onclick=async()=>{let stream,context,timer,paused=false;mic.disabled=true;try{paused=await api.pause();stream=await navigator.mediaDevices.getUserMedia({audio:api.cfg.inputDevice?{deviceId:{exact:api.cfg.inputDevice}}:true});context=new AudioContext();await context.resume();const source=context.createMediaStreamSource(stream),an=context.createAnalyser();source.connect(an);const values=new Uint8Array(an.fftSize);let peak=0;status.textContent='Fale agora…';timer=setInterval(()=>{an.getByteTimeDomainData(values);for(const v of values)peak=Math.max(peak,Math.abs(v-128));status.textContent='Entrada recebida: '+Math.round(peak/128*100)+'% de pico';},100);await new Promise(r=>setTimeout(r,2000));status.textContent=peak>2?'Microfone recebeu sinal. Agora teste se a resposta sai pelo dispositivo certo.':'Microfone abriu, mas não recebi sinal. Verifique mudo, volume e permissão.';await refresh();}catch(e){status.textContent='Microfone indisponível: '+e.message;}finally{clearInterval(timer);stream?.getTracks().forEach(t=>t.stop());await context?.close();api.resume(paused);mic.disabled=false;}};
    const play=el('button','Testar saída',testActions);play.type='button';play.onclick=()=>{api.preview();status.textContent='Teste solicitado ao Hub. Confirme se ouviu; se não ouviu, confira conexão, volume e dispositivo de saída.';};
    const advanced=el('details','',box);advanced.className='voice-advanced';el('summary','Avançado · modelos, fim de fala e armazenamento',advanced);
    const ids=['setVoiceAgent','setVoiceModel','setVoiceEffort','setVoiceFastMode','setVoiceEscalate','setVoiceGateLevel','setContinueSec','setSilenceSec','setSmartEnd','setAudioDays','setAudioHubMb','setAudioDeviceMb'];
    for(const id of ids){const node=document.getElementById(id)?.closest('label');if(node)advanced.append(node);}
    const catalog=document.getElementById('voiceCatalog');if(catalog){const detail=el('details');detail.className='voice-advanced';el('summary','Escolher timbre da voz',detail);catalog.before(detail);detail.append(catalog);}
    const listener=el('details','',box);listener.className='voice-listener';el('summary','Dispositivos da escuta',listener);
    const listenerNote=el('p','O listener precisa estar conectado para liberar a escolha.',listener);listenerNote.className='voice-device-meta';listenerNote.setAttribute('role','status');
    const ownershipStyle=el('style');ownershipStyle.textContent='.voice-ownership{border:1px solid #29445e;border-radius:10px;padding:10px;margin:8px 0 12px;background:#0b1622}.voice-ownership h4{margin:0 0 5px;font-size:12px}.voice-ownership p{margin:5px 0;color:var(--mut,#9aa7b8);font-size:11px;line-height:1.4}.voice-ownership select{width:100%;min-height:34px;padding:6px 8px;border:1px solid #29445e;border-radius:8px;color:inherit;background:#102033;font:inherit}.voice-ownership-actions{display:flex;gap:6px;flex-wrap:wrap;margin-top:8px}.voice-ownership-actions button{min-height:32px;padding:6px 9px;border:1px solid #29445e;border-radius:8px;color:#b9d5ee;background:#102033;font-size:10.5px}.voice-ownership-actions button:disabled{opacity:.48;cursor:not-allowed}.voice-ownership-status{display:block;min-height:1.4em;margin-top:8px!important;color:#b9d5ee!important}.voice-ownership-status[data-state=active]{color:#73e0d4!important}.voice-ownership-status[data-state=draining]{color:#f6c873!important}.voice-ownership-status[data-state=failed]{color:#fca5a5!important}';document.head.append(ownershipStyle);
    const ownership=el('section','',listener);ownership.className='voice-ownership';
    el('h4','Dispositivo que fica escutando continuamente',ownership);
    el('p','Este listener é independente do Runner que executa as tarefas. Só um dispositivo autorizado recebe lease e pode enviar áudio ao Hub.',ownership);
    const ownershipSelect=el('select','',ownership);ownershipSelect.setAttribute('aria-label','Listener de escuta');
    const ownershipActions=el('div','',ownership);ownershipActions.className='voice-ownership-actions';
    const ownershipUse=el('button','Usar este listener',ownershipActions);ownershipUse.type='button';
    const ownershipAllow=el('button','Autorizar dispositivo',ownershipActions);ownershipAllow.type='button';
    const ownershipRevoke=el('button','Revogar autorização',ownershipActions);ownershipRevoke.type='button';
    const ownershipToggle=el('button','Ativar escuta',ownershipActions);ownershipToggle.type='button';
    const ownershipFailover=el('button','Ligar failover',ownershipActions);ownershipFailover.type='button';
    const ownershipStatus=el('p','Nenhum listener selecionado.',ownership);ownershipStatus.className='voice-ownership-status';ownershipStatus.setAttribute('role','status');
    const ownershipOrder=el('div','',ownership);ownershipOrder.className='voice-failover-order';ownershipOrder.setAttribute('aria-live','polite');
    const listenerGrid=el('div','',listener);listenerGrid.className='voice-device-grid';
    const nativeInCard=el('div','',listenerGrid);nativeInCard.className='voice-device-card';
    const nativeInLabel=el('label','',nativeInCard);el('span','Microfone do listener (entrada)',nativeInLabel);const nativeIn=el('select','',nativeInLabel);nativeIn.setAttribute('aria-label','Microfone do listener');
    const nativeOutCard=el('div','',listenerGrid);nativeOutCard.className='voice-device-card';
    const nativeOutLabel=el('label','',nativeOutCard);el('span','Fone / saída do listener',nativeOutLabel);const nativeOut=el('select','',nativeOutLabel);nativeOut.setAttribute('aria-label','Saída do listener');
    const listenerActions=el('div','',listener);listenerActions.className='voice-test-actions';
    const save=el('button','Aplicar seleção',listenerActions);save.type='button';
    const fallbackMic=el('button','Usar microfone padrão / reserva',listenerActions);fallbackMic.type='button';fallbackMic.className='ghost';
    const retry=el('button','Reenviar falas que falharam neste listener',listenerActions);retry.type='button';retry.hidden=true;retry.onclick=()=>{api.tx({t:'wake_retry_delivery'});status.textContent='Nova tentativa solicitada para as falas preservadas no listener.';};
    let chosen={},confirmed={},draftDevices=null,pendingDevices=null,pendingRequestId='',localChoice=false,lastListenerState=null;
    let ownershipState={},ownershipDevices=[],ownershipEnabled=false,ownershipCommandPending=false,ownershipSelectedId='';
    const normalizeDevices=(value)=>({input:String(value?.input||''),output:String(value?.output||'')});
    const sameDevices=(a,b)=>!!a&&!!b&&String(a.input||'')===String(b.input||'')&&String(a.output||'')===String(b.output||'');
    const visibleDevices=()=>pendingDevices||draftDevices||chosen;
    const ownershipDevice=(id)=>ownershipDevices.find(device=>device&&device.deviceId===id);
    const ownershipLabel=(device)=>device?`${device.label||device.deviceId} · ${device.deviceId}`:'';
    const renderOwnershipOrder=()=>{
      ownershipOrder.replaceChildren();
      const authorized=ownershipDevices.filter(device=>device?.authorized===true&&device.capabilities?.wake===true&&device.capabilities?.capture===true);
      const authorizedIds=new Set(authorized.map(device=>String(device.deviceId||'')));
      const configured=[...(Array.isArray(ownershipState?.failoverOrder)?ownershipState.failoverOrder:[])].filter(id=>authorizedIds.has(String(id)));
      const heading=el('strong','Ordem de failover',ownershipOrder);heading.style.display='block';heading.style.marginTop='10px';
      const hint=el('p','O failover só usa dispositivos autorizados. Mova os dispositivos configurados ou adicione um ao fim da ordem.',ownershipOrder);hint.style.margin='4px 0 6px';
      if(!authorized.length){el('span','Nenhum dispositivo autorizado e capaz de escutar.',ownershipOrder);return;}
      const move=(id,position)=>ownershipCommand('/voice priority '+id+' '+position);
      configured.forEach((id,index)=>{
        const device=ownershipDevice(id),row=el('div','',ownershipOrder);row.style.cssText='display:grid;grid-template-columns:minmax(0,1fr) auto;gap:6px;align-items:center;padding:6px 0;border-top:1px solid #29445e';
        const main=el('div','',row);main.style.minWidth='0';const name=el('span',(index+1)+'. '+(device?.label||id),main);name.style.display='block';name.style.overflowWrap='anywhere';const meta=el('small',(device?.lifecycle||'offline')+' · '+id,main);meta.style.color='var(--mut,#9aa7b8)';meta.style.overflowWrap='anywhere';
        const actions=el('div','',row);actions.style.cssText='display:flex;gap:4px';
        if(index>0){const up=el('button','↑',actions);up.type='button';up.onclick=()=>move(id,index);up.setAttribute('aria-label','Subir '+(device?.label||id));up.title='Subir prioridade';}
        if(index<configured.length-1){const down=el('button','↓',actions);down.type='button';down.onclick=()=>move(id,index+2);down.setAttribute('aria-label','Descer '+(device?.label||id));down.title='Descer prioridade';}
      });
      authorized.filter(device=>!configured.includes(String(device.deviceId||''))).forEach(device=>{
        const id=String(device.deviceId||''),row=el('div','',ownershipOrder);row.style.cssText='display:grid;grid-template-columns:minmax(0,1fr) auto;gap:6px;align-items:center;padding:6px 0;border-top:1px solid #29445e';
        const main=el('div',(device.label||id)+' · não configurado',row);main.style.overflowWrap='anywhere';const add=el('button','Adicionar',row);add.type='button';add.onclick=()=>move(id,configured.length+1);add.setAttribute('aria-label','Adicionar '+(device.label||id)+' ao failover');
      });
    };
    const renderOwnership=()=>{
      const state=ownershipState||{},active=state.activeLease?.deviceId||'',desired=state.desiredDeviceId||'',selected=ownershipSelectedId&&ownershipDevice(ownershipSelectedId)?ownershipSelectedId:(desired||active);
      ownershipSelect.replaceChildren();
      const empty=el('option','Escolha o dispositivo que escuta',ownershipSelect);empty.value='';
      const rows=[...ownershipDevices].sort((a,b)=>String(a.label||a.deviceId).localeCompare(String(b.label||b.deviceId),'pt-BR'));
      for(const device of rows){
        const capable=device.capabilities?.wake===true&&device.capabilities?.capture===true;
        const suffix=!device.authorized?' · não autorizado':!capable?' · sem capacidade de escuta':` · ${device.lifecycle||'disponível'}`;
        const option=el('option',ownershipLabel(device)+suffix,ownershipSelect);option.value=String(device.deviceId||'');option.disabled=!capable;
      }
      ownershipSelect.value=selected&&ownershipDevice(selected)?selected:'';
      const picked=ownershipDevice(ownershipSelect.value),activeDevice=ownershipDevice(active),pending=ownershipState.activeLease?.state==='draining'||ownershipCommandPending;
      ownershipUse.disabled=!picked||!picked.authorized||!picked.capabilities?.wake||!picked.capabilities?.capture||pending;
      ownershipAllow.hidden=!picked||picked.authorized;ownershipAllow.disabled=!picked||pending;
      ownershipRevoke.hidden=!picked||!picked.authorized;ownershipRevoke.disabled=!picked||pending;
      ownershipToggle.textContent=ownershipEnabled?'Desativar escuta':'Ativar escuta';ownershipToggle.disabled=pending||(!ownershipEnabled&&!ownershipState.desiredDeviceId&&!ownershipDevices.some(device=>device.authorized));
      ownershipFailover.textContent=state.failoverEnabled?'Desligar failover':'Ligar failover';ownershipFailover.disabled=pending;
      ownershipStatus.dataset.state=state.activeLease?.state||'';
      if(state.activeLease?.state==='draining')ownershipStatus.textContent=`Transferindo a escuta de ${ownershipLabel(activeDevice)||state.activeLease.deviceId}. Aguarde o encerramento seguro.`;
      else if(active){ownershipStatus.textContent=`Listener ativo: ${ownershipLabel(activeDevice)||active}. Lease confirmado no epoch ${state.activeLease?.epoch??'?'}; o Runner continua separado.`;}
      else if(ownershipEnabled&&selected){ownershipStatus.textContent=`Escuta habilitada; aguardando ${ownershipLabel(picked)||selected} ficar disponível.`;}
      else if(!ownershipEnabled){ownershipStatus.textContent='Escuta desativada. A seleção permanece salva para reativar depois.';}
      else ownershipStatus.textContent='Nenhum listener ativo. Autorize e escolha um dispositivo disponível.';
      renderOwnershipOrder();
    };
    const ownershipCommand=(command)=>{if(!command||ownershipCommandPending)return;ownershipCommandPending=true;renderOwnership();const sent=api.tx({t:'voice_ownership_command',command,sessionId:'voice'});if(!sent){ownershipCommandPending=false;ownershipStatus.textContent='Não consegui enviar o controle de ownership ao Hub.';renderOwnership();}};
    ownershipSelect.onchange=()=>{ownershipSelectedId=ownershipSelect.value;renderOwnership();};
    ownershipUse.onclick=()=>{if(ownershipSelect.value)ownershipCommand('/voice use '+ownershipSelect.value);};
    ownershipAllow.onclick=()=>{if(ownershipSelect.value)ownershipCommand('/voice allow '+ownershipSelect.value);};
    ownershipRevoke.onclick=()=>{if(ownershipSelect.value)ownershipCommand('/voice revoke '+ownershipSelect.value);};
    ownershipToggle.onclick=()=>ownershipCommand(ownershipEnabled?'/voice off':'/voice on');
    ownershipFailover.onclick=()=>ownershipCommand('/voice failover '+(ownershipState.failoverEnabled?'off':'on'));
    const listenerOnline=(state)=>Number(state?.online??state?.connected??0)>0;
    const renderListener=(state)=>{const current=state||{},ds=Array.isArray(current.devices)?current.devices:[],visible=visibleDevices(),inputRows=fill(nativeIn,ds.filter(d=>d.input),visible.input,'native-input'),outputRows=fill(nativeOut,ds.filter(d=>d.output),visible.output,'native-output'),connected=listenerOnline(current),active=Number(current.active??current.connected??0)>0,micState=String(current.mic||'unknown');nativeIn.disabled=!connected;nativeOut.disabled=!connected;save.disabled=!connected;fallbackMic.disabled=!connected;retry.hidden=!current.delivery?.failed;retry.disabled=!connected;if(!connected)listenerNote.textContent='Listener do PC desconectado. Inicie-o para escolher microfone e fone.';else if(pendingDevices)listenerNote.textContent='Salvando seleção…';else if(draftDevices&&!sameDevices(draftDevices,confirmed))listenerNote.textContent='Seleção alterada. Clique em Aplicar seleção.';else if(!active)listenerNote.textContent='Listener conectado, aguardando autorização para escutar.';else if(micState==='error')listenerNote.textContent=`Listener conectado, mas o microfone escolhido falhou${current.micError?`: ${current.micError}`:''}. Escolha outro microfone.`;else if(micState==='silent')listenerNote.textContent=`Listener conectado, mas ${current.device||'o microfone escolhido'} está sem sinal. Verifique mute/haste ou use “Usar microfone padrão / reserva”.`;else if(!ds.length)listenerNote.textContent='Listener conectado, mas ainda não publicou dispositivos.';else listenerNote.textContent=`${inputRows.length} microfone(s) · ${outputRows.length} saída(s) compatível(is).`;};
    const rememberDraft=()=>{if(!lastListenerState||!listenerOnline(lastListenerState))return;draftDevices=normalizeDevices({input:nativeIn.value,output:nativeOut.value});};
    nativeIn.onchange=rememberDraft;nativeOut.onchange=rememberDraft;
    fallbackMic.onclick=()=>{if(!lastListenerState||!listenerOnline(lastListenerState))return;nativeIn.value='';rememberDraft();save.click();};
    save.onclick=()=>{if(!lastListenerState||!listenerOnline(lastListenerState))return;const next=normalizeDevices({input:nativeIn.value,output:nativeOut.value}),requestId=`wake-device-${Date.now()}-${Math.random().toString(36).slice(2)}`;pendingDevices=next;pendingRequestId=requestId;draftDevices=null;chosen=next;renderListener(lastListenerState);const sent=api.tx({t:'set_wake_devices',...next,requestId});if(!sent){pendingDevices=null;pendingRequestId='';chosen=confirmed;renderListener(lastListenerState);listenerNote.textContent='Não consegui enviar a seleção ao Hub.';}else listenerNote.textContent='Salvando seleção…';};
    navigator.mediaDevices?.addEventListener?.('devicechange',refresh);void refresh();
    return {handle(m){
      if(m.t==='wake_devices_result'){
        if(!pendingRequestId||m.requestId!==pendingRequestId)return;
        const requested=pendingDevices;pendingDevices=null;pendingRequestId='';draftDevices=null;
        if(m.ok){confirmed=normalizeDevices(m.devices||requested);chosen=confirmed;localChoice=true;if(lastListenerState)renderListener(lastListenerState);listenerNote.textContent='Seleção salva no listener.';}
        else{chosen=confirmed;if(lastListenerState)renderListener(lastListenerState);listenerNote.textContent='Não consegui salvar a seleção: '+String(m.error||'dispositivo indisponível');}
        return;
      }
      if(m.t==='voice_cfg'){
        const next=normalizeDevices(m.cfg?.devices);
        if((pendingDevices&&!sameDevices(next,pendingDevices))||(draftDevices&&!sameDevices(next,draftDevices))||(localChoice&&!sameDevices(next,confirmed)))return;
        const wasPending=!!pendingDevices;pendingDevices=null;pendingRequestId='';draftDevices=null;confirmed=next;chosen=next;if(wasPending)localChoice=true;if(lastListenerState)renderListener(lastListenerState);
      }
      if(m.t==='voice_ownership_state'){
        ownershipState=m.state||{};ownershipDevices=Array.isArray(m.devices)?m.devices:[];ownershipCommandPending=false;renderOwnership();
      }
      if(m.t==='voice_control_result'){
        ownershipState=m.state||ownershipState;ownershipDevices=Array.isArray(m.devices)?m.devices:ownershipDevices;ownershipCommandPending=false;renderOwnership();ownershipStatus.textContent=String(m.text||m.message||(m.ok?'Controle aplicado.':'Não foi possível aplicar o controle.'));
      }
      if(m.t==='voice_error'&&String(m.errorCode||'').startsWith('voice_')){ownershipCommandPending=false;renderOwnership();ownershipStatus.textContent=String(m.message||'O Hub recusou o controle do listener.');}
      if(m.t==='wake_state'){lastListenerState=m.listener||{};ownershipState=m.ownership||ownershipState;ownershipDevices=Array.isArray(m.ownershipDevices)?m.ownershipDevices:ownershipDevices;ownershipEnabled=m.enabled===true;renderOwnership();renderListener(lastListenerState);}
    }};
  };
})(globalThis);
