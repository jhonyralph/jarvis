/* Browser/Capacitor Realtime voice bridge.
 * The Hub mints the ephemeral secret; this file never receives the long-lived
 * OPENAI_API_KEY. Realtime tool calls return to the existing Jarvis conversation
 * coordinator so tasks, history and approvals remain in the Hub.
 */
(function(root){
  'use strict';
  const MODEL='gpt-realtime-2.1';
  const TOOL={type:'function',name:'jarvis_request',description:'Encaminha qualquer pergunta, consulta ou pedido do usuário ao Jarvis e retorna a resposta real do Hub.',parameters:{type:'object',properties:{text:{type:'string',description:'O pedido completo do usuário em português do Brasil.'}},required:['text'],additionalProperties:false}};
  const INSTRUCTIONS='Você é o Jarvis, assistente pessoal do usuário. Fale em português do Brasil, com respostas claras e naturais. Para qualquer pergunta, consulta, lembrete, agenda, notícia, projeto ou ação, use sempre a ferramenta jarvis_request e aguarde o resultado. Não diga que executou algo sem o resultado da ferramenta. Não peça para o usuário repetir o gatilho Jarvis enquanto esta sessão estiver ativa.';
  const uid=()=>{ try{return crypto.randomUUID().replace(/-/g,'');}catch(e){return String(Date.now())+Math.random().toString(16).slice(2);} };
  function createJarvisRealtime(api){
    api=api||{};
    let pc=null,dc=null,mic=null,audio=null,state='off',token=null,starting=null;
    const pending=new Map();
    const emit=(next,detail)=>{state=next;try{api.onState&&api.onState(next,detail||{});}catch(e){}};
    const cleanup=async(reason)=>{
      pending.clear();
      try{if(dc)dc.close();}catch(e){}
      try{if(pc)pc.close();}catch(e){}
      try{if(mic)mic.getTracks().forEach(t=>t.stop());}catch(e){}
      try{if(audio){audio.pause();audio.srcObject=null;}}catch(e){}
      dc=null;pc=null;mic=null;token=null;
      if(audio&&audio.parentNode)try{audio.remove();}catch(e){}
      audio=null;
      try{await api.onStop&&api.onStop(reason||'user');}catch(e){}
      emit('off',{reason:reason||'user'});
    };
    const fail=async(error)=>{
      const message=String(error&&error.message||error||'falha na sessão Realtime');
      try{await cleanup('error');}catch(e){}
      emit('error',{message});
      try{api.onError&&api.onError(message,error);}catch(e){}
      throw error instanceof Error?error:new Error(message);
    };
    const directAnswer=async(offerSdp,ephemeral)=>{
      const answer=await fetch('https://api.openai.com/v1/realtime/calls',{method:'POST',body:offerSdp,headers:{authorization:'Bearer '+ephemeral,'content-type':'application/sdp'}});
      const sdp=await answer.text();if(!answer.ok)throw new Error('OpenAI Realtime recusou a sessão (HTTP '+answer.status+')'+(sdp?': '+sdp.slice(0,240):''));
      return sdp;
    };
    const legacyFallbackAllowed=(error)=>/Tempo esgotado ao negociar o áudio Realtime com o Hub|Hub desconectado/i.test(String(error&&error.message||error||''));
    const send=(event)=>{if(!dc||dc.readyState!=='open')return false;dc.send(JSON.stringify(event));return true;};
    const sendSession=()=>send({type:'session.update',session:{type:'realtime',instructions:INSTRUCTIONS,output_modalities:['audio'],audio:{input:{turn_detection:{type:'server_vad',threshold:0.5,prefix_padding_ms:300,silence_duration_ms:650,create_response:true,interrupt_response:true}},output:{voice:(token&&token.voice)||'marin'}},tools:[TOOL],tool_choice:'auto'}});
    const requestTool=(event)=>{
      let args={};try{args=JSON.parse(event.arguments||'{}');}catch(e){args={};}
      const text=String(args.text||'').trim();
      if(!text){send({type:'conversation.item.create',item:{type:'function_call_output',call_id:event.call_id,output:JSON.stringify({error:'pedido vazio'})}});send({type:'response.create'});return;}
      const requestId='rt_'+uid().slice(0,46);
      pending.set(requestId,event.call_id);
      const ok=api.tx&&api.tx({t:'realtime_tool_call',requestId,callId:event.call_id,text,sessionId:api.session?api.session():'',runnerId:api.runner?api.runner():''});
      if(!ok){pending.delete(requestId);send({type:'conversation.item.create',item:{type:'function_call_output',call_id:event.call_id,output:JSON.stringify({error:'Hub desconectado'})}});send({type:'response.create'});}
    };
    const onEvent=(event)=>{
      if(!event||typeof event!=='object')return;
      try{api.onEvent&&api.onEvent(event);}catch(e){}
      if(event.type==='error'){const message=event.error&&event.error.message||'Erro na sessão Realtime';try{api.onError&&api.onError(message,event.error);}catch(e){};return;}
      if(event.type==='session.created'||event.type==='session.updated'||event.type==='session.started')emit('active',{event});
      else if(event.type==='input_audio_buffer.speech_started')emit('listening',{event});
      else if(event.type==='input_audio_buffer.speech_stopped'||event.type==='response.created')emit('thinking',{event});
      else if(event.type==='response.output_audio_transcript.delta'||event.type==='response.audio_transcript.delta'||event.type==='response.output_text.delta')try{api.onTranscript&&api.onTranscript(event.delta||'');}catch(e){}
      else if(event.type==='response.function_call_arguments.done'&&event.name==='jarvis_request')requestTool(event);
      else if(event.type==='response.done')emit('active',{event});
    };
    const handleHubMessage=(m)=>{
      if(!m||m.t!=='conversation_reply')return false;
      const callId=pending.get(m.requestId);if(!callId)return false;pending.delete(m.requestId);
      send({type:'conversation.item.create',item:{type:'function_call_output',call_id:callId,output:JSON.stringify({text:String(m.text||''),error:m.error===true})}});
      send({type:'response.create'});return true;
    };
    async function start(){
      if(state==='active'||state==='listening'||state==='thinking')return true;
      if(starting)return starting;
      starting=(async()=>{
        emit('connecting');
        try{
          if(!api.requestAnswer&&!api.requestToken)throw new Error('Hub não oferece uma forma de iniciar o Realtime');
          if(!root.RTCPeerConnection||!navigator.mediaDevices||!navigator.mediaDevices.getUserMedia)throw new Error('Este aparelho não suporta WebRTC/microfone neste contexto');
          try{await api.onStart&&api.onStart();}catch(e){throw e;}
          mic=await navigator.mediaDevices.getUserMedia({audio:{echoCancellation:true,noiseSuppression:true,autoGainControl:true}});
          pc=new root.RTCPeerConnection();
          audio=document.createElement('audio');audio.autoplay=true;audio.setAttribute('aria-hidden','true');audio.style.display='none';document.body.appendChild(audio);
          pc.ontrack=(event)=>{if(audio)audio.srcObject=event.streams&&event.streams[0]||null;};
          mic.getTracks().forEach(track=>pc.addTrack(track,mic));
          dc=pc.createDataChannel('oai-events');dc.onopen=()=>{sendSession();emit('active');};dc.onmessage=(event)=>{try{onEvent(JSON.parse(event.data));}catch(e){}};dc.onerror=(event)=>{try{api.onError&&api.onError('Canal Realtime falhou',event);}catch(e){}};
          const offer=await pc.createOffer();await pc.setLocalDescription(offer);
          let sdp;
          if(api.requestAnswer){
            try{ sdp=await api.requestAnswer(offer.sdp); }
            catch(proxyError){
              if(!api.requestToken||!legacyFallbackAllowed(proxyError))throw proxyError;
              token=await api.requestToken();
              if(!token||typeof token.value!=='string'||!token.value)throw new Error('O Hub não conseguiu emitir o token efêmero do Realtime');
              sdp=await directAnswer(offer.sdp,token.value);
            }
            if(sdp&&typeof sdp==='object'){ const result=sdp; sdp=result.sdp; if(typeof result.voice==='string'&&result.voice)token={voice:result.voice}; }
          }else{
            token=await api.requestToken();
            if(!token||typeof token.value!=='string'||!token.value)throw new Error('O Hub não conseguiu emitir o token efêmero do Realtime');
            sdp=await directAnswer(offer.sdp,token.value);
          }
          if(typeof sdp!=='string'||!sdp.trim())throw new Error('O Hub não devolveu o SDP do Realtime');
          await pc.setRemoteDescription({type:'answer',sdp});
          emit('active');return true;
        }catch(error){return fail(error);}
        finally{starting=null;}
      })();
      return starting;
    }
    async function stop(){if(state==='off'&&!starting)return false;if(starting){try{await starting;}catch(e){};}await cleanup('user');return true;}
    return {start,stop,toggle:()=>state==='off'?start():stop(),isActive:()=>state!=='off'&&state!=='error',state:()=>state,handleHubMessage,send,model:MODEL};
  }
  root.createJarvisRealtime=createJarvisRealtime;
})(window);
