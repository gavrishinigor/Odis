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

const notify=(callback,value)=>{try{callback?.(value);}catch{/* progress UI cannot interrupt recognition */}};
export function createLocalAsr({
  workerFactory=()=>new Worker(new URL('./local-asr-worker.js',import.meta.url),{type:'module'}),
  decode=decodeRecordedAudio,
  timeoutMs=15*60*1000,
}={}){
  let worker=null,nextId=0;
  const pending=new Map();
  function failAll(message){
    const old=worker;worker=null;
    for(const job of pending.values()){clearTimeout(job.timer);job.reject(new Error(message));}
    pending.clear();
    try{old?.terminate();}catch{/* already terminated */}
  }
  function receive(event,source){
    if(worker!==source)return;
    const message=event.data||{},job=pending.get(message.id);
    if(!job)return;
    if(message.type==='progress'){notify(job.onProgress,message.progress||message);return;}
    if(!['result','ready','error'].includes(message.type))return;
    clearTimeout(job.timer);pending.delete(message.id);
    if(message.type==='error'){job.reject(new Error(message.message||'Не удалось распознать речь локально.'));return;}
    if(message.type==='ready'){job.resolve();return;}
    const text=String(message.text??'').trim();
    if(!text)job.reject(new Error('Речь не распознана. Аудиозапись можно обработать повторно.'));
    else job.resolve(text);
  }
  function getWorker(){
    if(worker)return worker;
    worker=workerFactory();
    const source=worker;
    worker.onmessage=event=>receive(event,source);
    worker.onerror=event=>{if(worker===source)failAll(event.message||'Не удалось запустить локальное распознавание.');};
    worker.onmessageerror=()=>{if(worker===source)failAll('Ошибка обмена с локальным распознаванием.');};
    return worker;
  }
  function request(type,audio,onProgress){
    return new Promise((resolve,reject)=>{
      let destination;
      try{destination=getWorker();}catch(error){reject(error);return;}
      const id=++nextId;
      const timer=setTimeout(()=>failAll('Локальное распознавание не завершилось вовремя. Аудио сохранено для повтора.'),timeoutMs);
      pending.set(id,{resolve,reject,onProgress,timer});
      try{
        if(audio)destination.postMessage({type,id,audio},[audio.buffer]);
        else destination.postMessage({type,id});
      }catch(error){
        clearTimeout(timer);pending.delete(id);reject(error);
      }
    });
  }
  return{
    async transcribe(blob,{onProgress}={}){
      notify(onProgress,{status:'decode'});
      const audio=await decode(blob);
      if(!(audio instanceof Float32Array)||!audio.length)throw new Error('Нет звуковых данных после декодирования.');
      notify(onProgress,{status:'model'});
      return request('transcribe',audio,onProgress);
    },
    prefetch({onProgress}={}){return request('prefetch',null,onProgress);},
  };
}
const local=createLocalAsr();
export const localTranscribe=(blob,options)=>local.transcribe(blob,options);
export const prefetchLocalAsr=options=>local.prefetch(options);
