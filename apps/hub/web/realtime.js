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
    const pending=new Map();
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
    const cancelDelegations=()=>{
      for(const timer of delegationTimers.values())clearTimeout(timer);
      delegationTimers.clear();
    };
    const cleanup=async(reason,options={})=>{
      if(cleanupPromise)return cleanupPromise;
      cleanupPromise=(async()=>{
        const closingSessionId=liveSessionId;
        const graceful=options.graceful!==false;
        if(graceful&&!providerClosed)providerClosed=await closeProvider();
        cancelDelegations();
        pending.clear();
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
    const onEvent=(event)=>{
      if(!event||typeof event!=='object')return;
      try{api.onEvent&&api.onEvent(event);}catch(e){}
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
      else if(event.type==='input_audio_buffer.speech_started'){activity();inputTranscript='';emit('listening',{event});}
      else if(event.type==='input_audio_buffer.speech_stopped'||event.type==='response.created'){activity();emit('thinking',{event});}
      else if(event.type==='session.input_transcript.delta'){
        activity();
        inputTranscript=(inputTranscript+String(event.delta||'')).slice(-12000);
      }else if(event.type==='session.output_transcript.delta'||event.type==='response.output_audio_transcript.delta'||event.type==='response.audio_transcript.delta'||event.type==='response.output_text.delta'){
        activity();
        try{api.onTranscript&&api.onTranscript(event.delta||'');}catch(e){}
      }else if(event.type==='session.delegation.created'){activity();scheduleDelegation(event);}
      else if(event.type==='response.done'){activity();emit('active',{event});}
    };
    const handleHubMessage=(message)=>{
      const m=message||{};
      if((m.t==='gpt_live_idle_warning'||m.t==='gpt_live_idle_timeout'||m.t==='gpt_live_close_request')&&!currentSession(m))return false;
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
      if(m.t!=='conversation_reply')return false;
      const delegationId=pending.get(m.requestId);
      if(!delegationId)return false;
      pending.delete(m.requestId);
      sendCommentary(delegationId,String(m.text||'Não consegui concluir o pedido.'));
      return true;
    };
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
    return {start,stop,toggle:()=>state==='off'?start():stop(),isActive:()=>state!=='off'&&state!=='error',state:()=>state,handleHubMessage,handleHubDisconnect,send,model:MODEL};
  }
  root.createJarvisRealtime=createJarvisRealtime;
})(window);
