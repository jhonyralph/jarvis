/* Browser/Electron GPT-Live voice bridge.
 *
 * The Hub negotiates the WebRTC session and keeps the OpenAI credential. This
 * client only owns the microphone, speaker and data channel. Client delegation
 * sends the locally transcribed request back to the Hub so the normal Jarvis
 * runner/session permissions and conversation coordinator still apply.
 */
(function(root){
  'use strict';
  const MODEL='gpt-live-1.1';
  const uid=()=>{
    try{return root.crypto.randomUUID().replace(/-/g,'');}
    catch(e){return String(Date.now())+Math.random().toString(16).slice(2);}
  };
  const cleanText=(value,max)=>String(value||'').replace(/\s+/g,' ').trim().slice(0,max);
  const waitForIceGathering=pc=>new Promise((resolve,reject)=>{
    if(pc.iceGatheringState==='complete'){resolve();return;}
    let done=false;
    let listener;
    const finish=(error)=>{
      if(done)return;
      done=true;
      pc.removeEventListener('icegatheringstatechange',listener);
      if(error)reject(error);else resolve();
    };
    listener=()=>{if(pc.iceGatheringState==='complete')finish();};
    pc.addEventListener('icegatheringstatechange',listener);
    setTimeout(()=>finish(new Error('A coleta ICE do GPT-Live não terminou a tempo')),5000);
  });

  function createJarvisRealtime(api){
    api=api||{};
    let pc=null,dc=null,mic=null,audio=null,state='off',starting=null;
    let cleanupPromise=null,liveSessionId='',providerClosed=false,closeWaiter=null,activityAt=0;
    let inputTranscript='';
    // Transcrição da conversa inteira (2026-12-20): cada fala completa vai ao Hub, que guarda por
    // sessão do GPT-Live — é o que permite "salva o resumo dessa conversa/entrevista".
    let turnUser='';
    const turnAssistant={};
    let pendingPlanId='';
    let confirmationTimer=null;
    // Modo em que a sessão abriu ('typed_tools' ou 'textual_fallback'), devolvido pelo Hub. Só no
    // tipado a OpenAI aceita 'response.create' vindo do cliente.
    let sessionMode='';
    const pending=new Map();
    const typedPending=new Map();
    const typedConfirmationDelegations=new Set();
    const delegationTimers=new Map();
    const emit=(next,detail)=>{state=next;try{api.onState&&api.onState(next,detail||{});}catch(e){}};
    const send=(event)=>{
      if(!dc||dc.readyState!=='open')return false;
      try{dc.send(JSON.stringify(event));return true;}catch(e){return false;}
    };
    const currentSession=(message)=>!message||!message.liveSessionId||!liveSessionId||String(message.liveSessionId)===liveSessionId;
    const activity=()=>{
      const now=Date.now();
      if(now-activityAt<750)return;
      activityAt=now;
      try{api.onActivity&&api.onActivity(liveSessionId);}catch(e){}
    };
    const resolveProviderClosed=()=>{
      providerClosed=true;
      const waiter=closeWaiter;
      closeWaiter=null;
      if(waiter)waiter(true);
    };
    const closeProvider=()=>new Promise(resolve=>{
      if(providerClosed){resolve(true);return;}
      if(!dc||dc.readyState!=='open'){resolve(false);return;}
      let done=false;
      const finish=value=>{if(done)return;done=true;if(closeWaiter===finish)closeWaiter=null;clearTimeout(timer);resolve(!!value);};
      const timer=setTimeout(()=>finish(false),8000);
      closeWaiter=finish;
      if(!send({type:'session.close',event_id:'jarvis_close_'+uid()}))finish(false);
    });
    const sendCommentary=(delegationId,text)=>send({
      type:'session.commentary.append',
      event_id:'jarvis_result_'+uid(),
      delegation_id:delegationId,
      content:cleanText(text,1800),
    });
    const transcriptOut=(role,text)=>{
      const clean=cleanText(text,8000);
      if(!clean||!liveSessionId||!api.tx)return;
      try{api.tx({t:'gpt_live_transcript',liveSessionId,role,text:clean,ts:Date.now()});}catch(e){}
    };
    const flushUser=()=>{const text=turnUser;turnUser='';transcriptOut('user',text);};
    // O mesmo texto pode chegar por mais de um tipo de evento (áudio e texto): fica o mais completo.
    const flushAssistant=()=>{
      let best='';
      for(const key of Object.keys(turnAssistant)){if(turnAssistant[key].length>best.length)best=turnAssistant[key];delete turnAssistant[key];}
      transcriptOut('assistant',best);
    };
    const cancelDelegations=()=>{
      for(const timer of delegationTimers.values())clearTimeout(timer);
      delegationTimers.clear();
    };
    const cleanup=async(reason,options={})=>{
      if(cleanupPromise)return cleanupPromise;
      cleanupPromise=(async()=>{
        const closingSessionId=liveSessionId;
        flushUser();flushAssistant();
        const graceful=options.graceful!==false;
        if(graceful&&!providerClosed)providerClosed=await closeProvider();
        cancelDelegations();
        if(confirmationTimer)clearTimeout(confirmationTimer);
        confirmationTimer=null;
        pending.clear();
        typedPending.clear();
        typedConfirmationDelegations.clear();
        pendingPlanId='';
        sessionMode='';
        inputTranscript='';
        try{if(dc)dc.close();}catch(e){}
        try{if(pc)pc.close();}catch(e){}
        try{if(mic)mic.getTracks().forEach(track=>track.stop());}catch(e){}
        try{if(audio){audio.pause();audio.srcObject=null;}}catch(e){}
        dc=null;pc=null;mic=null;
        if(audio&&audio.parentNode)try{audio.remove();}catch(e){}
        audio=null;
        try{await api.onStop&&api.onStop(reason||'user',{liveSessionId:closingSessionId,providerClosed});}catch(e){}
        liveSessionId='';
        closeWaiter=null;
        providerClosed=false;
        activityAt=0;
        emit('off',{reason:reason||'user'});
      })().finally(()=>{cleanupPromise=null;});
      return cleanupPromise;
    };
    const fail=async(error)=>{
      const message=String(error&&error.message||error||'falha na sessão GPT-Live');
      try{await cleanup('error',{graceful:false});}catch(e){}
      emit('error',{message});
      try{api.onError&&api.onError(message,error);}catch(e){}
      throw error instanceof Error?error:new Error(message);
    };
    const scheduleDelegation=(event)=>{
      const delegation=event&&event.delegation;
      if(!delegation||delegation.target!=='client'||typeof delegation.id!=='string'||!delegation.id)return;
      const delegationId=delegation.id;
      if(delegationTimers.has(delegationId))return;
      send({
        type:'session.thinking.append',
        event_id:'jarvis_thinking_'+uid(),
        delegation_id:delegationId,
        content:'',
      });
      const timer=setTimeout(()=>{
        delegationTimers.delete(delegationId);
        if(!dc||dc.readyState!=='open'||state==='off')return;
        const text=cleanText(inputTranscript,20000);
        inputTranscript='';
        if(!text){
          sendCommentary(delegationId,'Não consegui entender o pedido. Pode repetir?');
          return;
        }
        const requestId='live_'+uid();
        pending.set(requestId,delegationId);
        activity();
        const ok=api.tx&&api.tx({
          t:'gpt_live_delegation',
          requestId,
          delegationId,
          text,
          sessionId:api.session?api.session():'',
          runnerId:api.runner?api.runner():''
        });
        if(!ok){
          pending.delete(requestId);
          sendCommentary(delegationId,'O Hub está desconectado. Tente novamente em instantes.');
        }
      },250);
      delegationTimers.set(delegationId,timer);
      emit('thinking',{event});
    };
    const sendTypedToolOutput=(callId,payload)=>{
      if(!callId)return false;
      const output=JSON.stringify({
        text:cleanText(payload&&payload.text||'',1800),
        status:String(payload&&payload.status||'failed'),
        verified:payload&&payload.verified===true,
        error:payload&&payload.error===true,
        ...(payload&&payload.data&&typeof payload.data==='object'?{data:payload.data}:{}),
      });
      return send({type:'response.item.create',item:{type:'function_call_output',call_id:callId,output}})&&send({type:'response.create'});
    };
    const handleResponsesToolCall=(event)=>{
      const envelope=event&&event.type==='response.event'?event.event:event;
      if(!envelope||envelope.type!=='response.output_item.done')return false;
      const item=envelope.item;
      if(!item||item.type!=='function_call'||typeof item.call_id!=='string'||typeof item.name!=='string')return false;
      let args={};
      if(typeof item.arguments==='string'&&item.arguments.trim()){
        try{const parsed=JSON.parse(item.arguments);if(parsed&&typeof parsed==='object'&&!Array.isArray(parsed))args=parsed;}catch(e){/* Hub will reject malformed arguments. */}
      }else if(item.arguments&&typeof item.arguments==='object'&&!Array.isArray(item.arguments))args=item.arguments;
      const requestId='live_'+uid();
      const utterance=cleanText(inputTranscript,20000);
      typedPending.set(requestId,{callId:item.call_id});
      const ok=api.tx&&api.tx({
        t:'gpt_live_tool_call',liveSessionId,requestId,callId:item.call_id,toolId:item.name,arguments:args,
        utterance,
        sessionId:api.session?api.session():'',runnerId:api.runner?api.runner():''
      });
      if(!ok){
        typedPending.delete(requestId);
        sendTypedToolOutput(item.call_id,{text:'O Hub está desconectado. Tente novamente em instantes.',status:'failed',error:true});
      }
      activity();
      emit('thinking',{event});
      return true;
    };
    const scheduleTypedConfirmation=()=>{
      if(!pendingPlanId)return;
      if(confirmationTimer)clearTimeout(confirmationTimer);
      confirmationTimer=setTimeout(()=>{
        confirmationTimer=null;
        const text=cleanText(inputTranscript,20000);
        inputTranscript='';
        if(!text||!liveSessionId||state==='off')return;
        const requestId='live_'+uid();
        const delegationId='jarvis_confirm_'+uid();
        typedConfirmationDelegations.add(delegationId);
        pending.set(requestId,delegationId);
        const ok=api.tx&&api.tx({
          t:'gpt_live_delegation',liveSessionId,requestId,delegationId,text,
          sessionId:api.session?api.session():'',runnerId:api.runner?api.runner():''
        });
        if(!ok){
          pending.delete(requestId);
          typedConfirmationDelegations.delete(delegationId);
          send({type:'session.thinking.append',event_id:'jarvis_confirm_error_'+uid(),delegation_id:null,content:'O Hub está desconectado; não confirmei nenhuma ação.'});
        }
      },700);
    };
    const onEvent=(event)=>{
      if(!event||typeof event!=='object')return;
      try{api.onEvent&&api.onEvent(event);}catch(e){}
      if(handleResponsesToolCall(event))return;
      if(event.type==='session.closed'){
        resolveProviderClosed();
        if(!cleanupPromise)void cleanup('provider_closed',{graceful:false});
        return;
      }
      if(event.type==='error'){
        const message=event.error&&event.error.message||'Erro na sessão GPT-Live';
        void cleanup('provider',{graceful:false}).then(()=>{
          emit('error',{message});
          try{api.onError&&api.onError(message,event.error||event);}catch(e){}
        });
        return;
      }
      if(event.type==='session.created'||event.type==='session.updated'||event.type==='session.started'){activity();emit('active',{event});}
      else if(event.type==='input_audio_buffer.speech_started'){activity();inputTranscript='';flushAssistant();emit('listening',{event});}
      else if(event.type==='input_audio_buffer.speech_stopped'||event.type==='response.created'){activity();emit('thinking',{event});}
      else if(event.type==='session.input_transcript.delta'){
        activity();
        inputTranscript=(inputTranscript+String(event.delta||'')).slice(-12000);
        turnUser=(turnUser+String(event.delta||'')).slice(-20000);
        scheduleTypedConfirmation();
      }else if(event.type==='session.output_transcript.delta'||event.type==='response.output_audio_transcript.delta'||event.type==='response.audio_transcript.delta'||event.type==='response.output_text.delta'){
        activity();
        if(turnUser.trim())flushUser();
        turnAssistant[event.type]=((turnAssistant[event.type]||'')+String(event.delta||'')).slice(-20000);
        try{api.onTranscript&&api.onTranscript(event.delta||'');}catch(e){}
      }else if(event.type==='session.delegation.created'){activity();flushUser();scheduleDelegation(event);}
      else if(event.type==='response.done'){activity();flushUser();flushAssistant();emit('active',{event});}
    };
    const handleHubMessage=(message)=>{
      const m=message||{};
      if((m.t==='gpt_live_idle_warning'||m.t==='gpt_live_idle_timeout'||m.t==='gpt_live_close_request')&&!currentSession(m))return false;
      if(m.t==='live_reply'&&currentSession(m)){
        const typed=typedPending.get(m.requestId);
        if(!typed)return false;
        typedPending.delete(m.requestId);
        const planId=m.data&&typeof m.data.planId==='string'?m.data.planId:'';
        const status=String(m.status||'');
        if(planId&&status==='accepted')pendingPlanId=planId;
        else if(status&&status!=='accepted')pendingPlanId='';
        sendTypedToolOutput(typed.callId,m);
        return true;
      }
      if(m.t==='gpt_live_idle_warning'){
        try{api.onIdleWarning&&api.onIdleWarning(m);}catch(e){}
        emit(state,{idleWarning:true,detail:m});
        return true;
      }
      if(m.t==='gpt_live_idle_timeout'){
        try{api.onIdleTimeout&&api.onIdleTimeout(m);}catch(e){}
        void stop('idle_timeout');
        return true;
      }
      if(m.t==='gpt_live_close_request'){
        void stop(String(m.reason||'hub_request'));
        return true;
      }
      if(m.t==='gpt_live_stop_confirmed'){
        try{api.onStopConfirmed&&api.onStopConfirmed(m);}catch(e){}
        emit('off',{reason:String(m.reason||'confirmed'),stopConfirmed:true,detail:m});
        return true;
      }
      if(m.t!=='conversation_reply')return false;
      const delegationId=pending.get(m.requestId);
      if(!delegationId)return false;
      pending.delete(m.requestId);
      if(typedConfirmationDelegations.delete(delegationId)){
        pendingPlanId='';
        send({type:'session.thinking.append',event_id:'jarvis_confirm_result_'+uid(),delegation_id:null,content:cleanText(m.text||'Não consegui concluir a confirmação.',1800)});
        return true;
      }
      sendCommentary(delegationId,String(m.text||'Não consegui concluir o pedido.'));
      return true;
    };
    // Chat de texto junto da voz (2026-12-20): o que o dono digita, cola ou anexa entra no contexto da
    // Live pelo MESMO evento que já entrega os resultados do Hub ('session.thinking.append'), em pedaços
    // de 1.800 caracteres (o teto que o resto deste arquivo usa). No modo tipado, 'response.create' faz
    // ela responder na hora; no de texto (o evento não é permitido), ela usa o conteúdo na próxima fala.
    const INJECT_CHUNK=1800, INJECT_MAX_CHUNKS=8;
    function injectText(text,options){
      const body=String(text||'').trim();
      if(!body)return {ok:false,error:'mensagem vazia'};
      if(!dc||dc.readyState!=='open'||!liveSessionId)return {ok:false,error:'GPT-Live não está ativo'};
      const label=String(options&&options.label||'Mensagem digitada pelo usuário no chat; responda a ela');
      const chunks=[];
      for(let i=0;i<body.length&&chunks.length<INJECT_MAX_CHUNKS;i+=INJECT_CHUNK)chunks.push(body.slice(i,i+INJECT_CHUNK));
      const truncated=body.length>INJECT_CHUNK*INJECT_MAX_CHUNKS;
      let ok=true;
      chunks.forEach((part,i)=>{
        const n=chunks.length, last=truncated&&i===n-1;
        const head=n<2?`${label}:\n`:(last?`${label} (parte ${i+1}/${n}, o resto foi cortado):\n`:`${label} (parte ${i+1}/${n}):\n`);
        ok=send({type:'session.thinking.append',event_id:'jarvis_chat_'+uid(),delegation_id:null,content:head+part})&&ok;
      });
      if(options&&options.note)ok=send({type:'session.thinking.append',event_id:'jarvis_chat_note_'+uid(),delegation_id:null,content:String(options.note).slice(0,INJECT_CHUNK)})&&ok;
      if(!(options&&options.transcript===false)){try{api.tx&&api.tx({t:'gpt_live_transcript',liveSessionId,role:'user',text:'[chat] '+body.slice(0,4000),ts:Date.now()});}catch(e){}}
      if(ok&&sessionMode==='typed_tools'&&!(options&&options.respond===false))send({type:'response.create'});
      activity();
      return {ok,truncated,mode:sessionMode};
    }
    async function start(){
      if(state==='active'||state==='listening'||state==='thinking')return true;
      if(starting)return starting;
      starting=(async()=>{
        emit('connecting');
        try{
          if(!api.requestOpen||!api.requestAnswer)throw new Error('Hub não oferece uma sessão GPT-Live');
          const media=root.navigator&&root.navigator.mediaDevices;
          if(!root.RTCPeerConnection||!media||!media.getUserMedia)throw new Error('Este aparelho não suporta WebRTC/microfone neste contexto');
          const opened=await api.requestOpen();
          liveSessionId=String(opened&&opened.liveSessionId||'');
          if(!liveSessionId)throw new Error('O Hub não devolveu o identificador da sessão GPT-Live');
          providerClosed=false;
          try{await api.onStart&&api.onStart(liveSessionId);}catch(e){throw e;}
          mic=await media.getUserMedia({audio:{echoCancellation:true,noiseSuppression:true,autoGainControl:true}});
          pc=new root.RTCPeerConnection();
          audio=root.document.createElement('audio');
          audio.autoplay=true;audio.setAttribute('aria-hidden','true');audio.style.display='none';
          root.document.body.appendChild(audio);
          pc.ontrack=(event)=>{if(audio)audio.srcObject=event.streams&&event.streams[0]||null;};
          mic.getTracks().forEach(track=>pc.addTrack(track,mic));
          dc=pc.createDataChannel('oai-events');
          dc.onopen=()=>emit('active');
          dc.onmessage=(event)=>{try{onEvent(JSON.parse(event.data));}catch(e){}};
          dc.onerror=(event)=>{try{api.onError&&api.onError('Canal GPT-Live falhou',event);}catch(e){}};
          const offer=await pc.createOffer();
          await pc.setLocalDescription(offer);
          await waitForIceGathering(pc);
          const answer=await api.requestAnswer(pc.localDescription&&pc.localDescription.sdp||offer.sdp,liveSessionId);
          const sdp=typeof answer==='string'?answer:answer&&answer.sdp;
          if(typeof sdp!=='string'||!sdp.trim())throw new Error('O Hub não devolveu o SDP do GPT-Live');
          sessionMode=answer&&typeof answer==='object'&&typeof answer.mode==='string'?answer.mode:'';
          await pc.setRemoteDescription({type:'answer',sdp});
          emit('active');
          return true;
        }catch(error){return fail(error);}
        finally{starting=null;}
      })();
      return starting;
    }
    async function stop(reason='user'){
      if(state==='off'&&!starting)return false;
      if(starting){try{await starting;}catch(e){}}
      await cleanup(reason,{graceful:true});
      return true;
    }
    const handleHubDisconnect=()=>{if(state!=='off')void cleanup('hub_disconnected',{graceful:true});return true;};
    return {start,stop,toggle:()=>state==='off'?start():stop(),isActive:()=>state!=='off'&&state!=='error',state:()=>state,handleHubMessage,handleHubDisconnect,send,injectText,mode:()=>sessionMode,liveSessionId:()=>liveSessionId,model:MODEL};
  }
  root.createJarvisRealtime=createJarvisRealtime;
})(window);
