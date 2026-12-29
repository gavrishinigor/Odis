import { readPcmWav,conditionSpeech } from './pcm-audio.js';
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
  const direct=readPcmWav(source);if(direct)return direct;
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



// The decoder lives in one isolated worker, avoiding main-thread stalls and
// concurrent model allocations. A compact local model is a fallback only if
// the high-accuracy engine cannot initialize or its worker crashes.
const notify=(callback,value)=>{try{callback?.(value);}catch{}};
export function createLocalAsr({
  workerFactory=()=>new Worker(new URL('./sherpa-worker.js',import.meta.url)),
  decode=decodeRecordedAudio, timeoutMs=6*60*1000
}={}){
  let worker=null,engine='gigaam',id=0,queue=Promise.resolve();
  const jobs=new Map(),listeners=new Set();
  function failAll(error){
    const old=worker;worker=null;try{old?.terminate()}catch{}
    for(const job of jobs.values()){clearTimeout(job.timer);job.reject(error);}jobs.clear();
  }
  function getWorker(){
    if(worker)return worker;
    const w=workerFactory();worker=w;
    w.onmessage=({data:m})=>{
      if(worker!==w)return;const job=jobs.get(m.id);if(!job)return;
      if(m.type==='progress'){notify(job.onProgress,m.progress);for(const fn of listeners)if(fn!==job.onProgress)notify(fn,m.progress);return}
      if(!['result','ready','error'].includes(m.type))return;
      clearTimeout(job.timer);jobs.delete(m.id);
      if(m.type==='error'){const e=Error(m.message);e.stage=m.stage;job.reject(e);}
      else job.resolve(m);
    };
    w.onerror=e=>{if(worker===w){const error=Error(e.message||'Локальный движок недоступен.');error.stage='worker';failAll(error);}};
    w.onmessageerror=()=>{if(worker===w){const error=Error('Ошибка обмена с моделью.');error.stage='worker';failAll(error);}};
    return w;
  }
  function request(type,audio,onProgress){
    return new Promise((resolve,reject)=>{
      const n=++id;let w;
      try{w=getWorker();}catch(e){e.stage='worker';reject(e);return}
      const timer=setTimeout(()=>{const e=Error('Модель не ответила вовремя.');e.stage='worker';failAll(e);},timeoutMs);
      jobs.set(n,{resolve,reject,timer,onProgress});
      try{
        // Keep original PCM on the page for fallback or retry.
        const copy=audio?.slice();w.postMessage({id:n,type,engine,audio:copy},copy?[copy.buffer]:[]);
      }catch(e){clearTimeout(timer);jobs.delete(n);e.stage='worker';reject(e);}
    });
  }
  async function run(type,audio,onProgress){
    try{return await request(type,audio,onProgress)}catch(error){
      if(engine!=='gigaam'||error.stage==='empty')throw error;
      failAll(error);engine='zipformer';notify(onProgress,{status:'fallback'});for(const fn of listeners)if(fn!==onProgress)notify(fn,{status:'fallback'});
      return request(type,audio,onProgress);
    }
  }
  function enqueue(fn){const job=queue.then(fn);queue=job.catch(()=>{});return job}
  return{
    prefetch({onProgress}={}){
      return enqueue(()=>run('prefetch',null,onProgress));
    },
    async transcribe(blob,{onProgress}={}){
      notify(onProgress,{status:'decode'});const input=await decode(blob);
      if(!(input instanceof Float32Array)||!input.length)throw Error('Нет звуковых данных.');
      const audio=conditionSpeech(input);
      if(onProgress)listeners.add(onProgress);
      try{const result=await enqueue(()=>run('transcribe',audio,onProgress));return result.text;}
      finally{listeners.delete(onProgress);}
    }
  };
}
const local=createLocalAsr();
export const localTranscribe=(blob,options)=>local.transcribe(blob,options);
export const prefetchLocalAsr=options=>local.prefetch(options);
