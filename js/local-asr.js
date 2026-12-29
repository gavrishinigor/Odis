// Local-only recognition. Audio is decoded on the device, then transferred to
// a same-origin Worker. Neither microphone samples nor text are sent anywhere.
export const LOCAL_SAMPLE_RATE=16000;
export function localAsrSupported(){
  return typeof globalThis.Worker==='function' && Boolean(globalThis.OfflineAudioContext||globalThis.webkitOfflineAudioContext||globalThis.AudioContext||globalThis.webkitAudioContext);
}

// AudioBuffer -> 16 kHz mono. The browser normally resamples while decoding.
// This also handles browsers that decode at their native hardware sample rate.
export function mono16k(buffer, targetRate=LOCAL_SAMPLE_RATE){
  const inputLength=Number(buffer.length);
  const sampleRate=Number(buffer.sampleRate);
  const channelCount=Number(buffer.numberOfChannels);
  if(!Number.isFinite(sampleRate)||sampleRate<=0||!inputLength||!channelCount)throw new Error('В записи нет звуковых данных.');
  const channels=Array.from({length:channelCount},(_,i)=>buffer.getChannelData(i));
  const ratio=sampleRate/targetRate;
  const output=new Float32Array(Math.max(1,Math.round(inputLength/ratio)));
  const at=index=>{
    if(index<0||index>=inputLength)return 0;
    let sum=0;
    for(const channel of channels)sum+=channel[index]||0;
    return sum/channelCount;
  };
  if(ratio===1){for(let i=0;i<output.length;i++)output[i]=at(i);return output;}
  for(let i=0;i<output.length;i++){
    const begin=i*ratio;
    if(ratio>1){
      // Area average reduces aliasing on e.g. 48k -> 16k and is deterministic.
      const end=Math.min(inputLength,(i+1)*ratio);
      let sum=0,weight=0;
      for(let j=Math.floor(begin);j<Math.ceil(end);j++){
        const w=Math.max(0,Math.min(end,j+1)-Math.max(begin,j));
        sum+=at(j)*w;weight+=w;
      }
      output[i]=weight?sum/weight:0;
    }else{
      const index=Math.floor(begin), frac=begin-index;
      output[i]=at(index)*(1-frac)+at(Math.min(inputLength-1,index+1))*frac;
    }
  }
  return output;
}

function decodeWith(context,bytes){
  // Safari has had both callback-based and Promise-based decodeAudioData.
  return new Promise((resolve,reject)=>{
    try{
      const promise=context.decodeAudioData(bytes,resolve,reject);
      promise?.then?.(resolve,reject);
    }catch(error){reject(error);}
  });
}
export async function decodeRecordedAudio(blob,{
  OfflineContext=globalThis.OfflineAudioContext||globalThis.webkitOfflineAudioContext,
  LiveContext=globalThis.AudioContext||globalThis.webkitAudioContext,
}={}){
  if(!blob?.size)throw new Error('Нет звука в записи.');
  const factories=[];
  if(OfflineContext)factories.push(()=>new OfflineContext(1,1,LOCAL_SAMPLE_RATE));
  if(LiveContext)factories.push(()=>new LiveContext({sampleRate:LOCAL_SAMPLE_RATE}),()=>new LiveContext());
  if(!factories.length)throw new Error('Браузер не поддерживает локальное декодирование аудио.');
  const source=await blob.arrayBuffer();
  let lastError;
  for(const make of factories){
    let context;
    try{
      context=make();
      // decodeAudioData may detach its ArrayBuffer. Keep the original for
      // a fallback decoder and the Blob for an explicit retry.
      const audio=await decodeWith(context,source.slice(0));
      return mono16k(audio);
    }catch(error){lastError=error;}
    finally{if(context?.close)try{await context.close();}catch{/* context already closed */}}
  }
  throw new Error('Не удалось декодировать запись на устройстве. '+(lastError?.message||'Попробуйте повторить.'));
}


// Vosk-browser's actual decoder runs in its own embedded Web Worker. No
// network recognition or nested worker is required. Assets are same-origin.
const notify=(callback,value)=>{try{callback?.(value);}catch{/* progress cannot interrupt recognition */}};
export async function loadVoskModel(){
  await import('../asr/vosk/vosk.js');
  const url=new URL('../asr/vosk/ru-small-0.22.tar.gz',import.meta.url);
  if(url.origin!==globalThis.location.origin)throw new Error('Model must be same-origin');
  const model=new globalThis.Vosk.Model(url.href,-2);
  return new Promise((resolve,reject)=>{
    let settled=false;
    const finish=(error)=>{
      if(settled)return;settled=true;
      clearTimeout(timer);
      if(error){try{model.terminate()}catch{};reject(error)}
      else resolve(model);
    };
    const timer=setTimeout(()=>finish(new Error('Не удалось загрузить локальную модель.')),180000);
    model.on('load',m=>finish(m.result?null:new Error('Ошибка загрузки локальной модели.')));
    model.on('error',m=>finish(new Error(m.error||'Ошибка локальной модели.')));
  });
}
export function createLocalAsr({modelLoader=loadVoskModel,decode=decodeRecordedAudio,timeoutMs=180000}={}){
  let model=null,loading=null,queue=Promise.resolve();
  function getModel(){
    if(model)return Promise.resolve(model);
    if(!loading)loading=modelLoader().then(m=>{model=m;return m}).catch(e=>{loading=null;throw e});
    return loading;
  }
  function reset(){
    try{model?.terminate()}catch{}
    model=null;loading=null;
  }
  function recognize(m,audio){
    return new Promise((resolve,reject)=>{
      const r=new m.KaldiRecognizer(LOCAL_SAMPLE_RATE);
      const segments=[];
      let offset=0, final=false, done=false;
      const finish=(error)=>{
        if(done)return;done=true;clearTimeout(timer);
        try{r.remove()}catch{}
        if(error)reject(error);
        else{
          const text=segments.join(' ').trim();
          if(text)resolve(text);
          else reject(new Error('Речь не распознана. Можно повторить обработку записи.'));
        }
      };
      const timer=setTimeout(()=>finish(new Error('Распознавание не завершилось вовремя.')),timeoutMs);
      const next=()=>{
        if(done)return;
        if(offset<audio.length){
          // Await the result/partial acknowledgement from each chunk. A long
          // utterance with pauses never loses its intermediate final segments.
          const end=Math.min(offset+LOCAL_SAMPLE_RATE,audio.length);
          r.acceptWaveformFloat(audio.subarray(offset,end),LOCAL_SAMPLE_RATE);
          offset=end;
        }else if(!final){final=true;r.retrieveFinalResult();}
      };
      r.on('error',m=>finish(new Error(m.error||'Ошибка распознавания.')));
      r.on('partialresult',()=>{if(!final)next()});
      r.on('result',m=>{
        if(m.result?.text?.trim())segments.push(m.result.text.trim());
        if(final)finish();else next();
      });
      try{next()}catch(e){finish(e)}
    });
  }
  return{
    prefetch({onProgress}={}){
      notify(onProgress,{status:'loading'});return getModel().then(()=>undefined);
    },
    async transcribe(blob,{onProgress}={}){
      notify(onProgress,{status:'decode'});
      const audio=await decode(blob);
      if(!(audio instanceof Float32Array)||!audio.length)throw new Error('Нет звуковых данных после декодирования.');
      let peak=0,sum=0;
      for(const sample of audio){peak=Math.max(peak,Math.abs(sample));sum+=sample*sample}
      if(peak<.003||Math.sqrt(sum/audio.length)<.0003)throw new Error('В записи слишком мало звука. Проверьте микрофон.');
      if(!model)notify(onProgress,{status:'model'});
      const run=async()=>{
        const m=await getModel();
        notify(onProgress,{status:'transcribing'});
        try{return await recognize(m,audio)}catch(e){reset();throw e}
      };
      const job=queue.then(run);queue=job.catch(()=>{});return job;
    },
  };
}
const local=createLocalAsr();
export const localTranscribe=(blob,options)=>local.transcribe(blob,options);
export const prefetchLocalAsr=options=>local.prefetch(options);
