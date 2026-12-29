// ODIS offline speech recognition. All code, WASM and weights are served by ODIS itself.
// Pinned Transformers.js 3.8.1 + Whisper multilingual base (8-bit ONNX).
import { env, pipeline } from '../asr/runtime/transformers.min.js';

// Even a misconfigured library URL must not send data to any external origin.
const fetchLocal = self.fetch.bind(self);
self.fetch = (input,options) => {
  const url = new URL(typeof input === 'string' ? input : input.url || input.href, self.location.href);
  if (url.origin !== self.location.origin) return Promise.reject(new Error('Внешние запросы распознавания отключены.'));
  return fetchLocal(input,options);
};
env.allowRemoteModels = false;
env.allowLocalModels = true;
env.localModelPath = new URL('../asr/models/', import.meta.url).href;
env.useBrowserCache = false; // ODIS service worker caches the pinned artifacts once.
env.backends.onnx.wasm.wasmPaths = new URL('../asr/runtime/', import.meta.url).href;
env.backends.onnx.wasm.numThreads = 1; // GitHub Pages is not cross-origin isolated.
env.backends.onnx.wasm.proxy = false; // inference already runs in a dedicated worker.

let recognizer = null, loading = null, activeId = null;
function progress(value) {
  self.postMessage({ type:'progress', id:activeId, progress:value });
}
async function getRecognizer() {
  if (recognizer) return recognizer;
  if (!loading) loading = pipeline('automatic-speech-recognition', 'whisper-base', {
    device:'wasm', dtype:'q8', progress_callback:progress,
  }).then(value => { recognizer=value; return value; }).catch(error => { loading=null; throw error; });
  return loading;
}
let queue = Promise.resolve();
async function handle(message) {
  if (!['prefetch','transcribe'].includes(message.type)) return;
  activeId=message.id;
  try {
    if (message.type==='prefetch') {
      await getRecognizer();
      self.postMessage({type:'ready',id:message.id});
      return;
    }
    const audio=message.audio;
    if (!(audio instanceof Float32Array) || audio.length < 1600) throw new Error('Слишком короткая запись.');
    let peak=0, sum=0;
    for (let i=0;i<audio.length;i++) { const value=audio[i]; peak=Math.max(peak,Math.abs(value)); sum+=value*value; }
    if (peak < .006 || Math.sqrt(sum/audio.length) < .0008) throw new Error('В записи слишком мало звука. Проверьте микрофон.');
    const transcriber=await getRecognizer();
    progress({status:'transcribing'});
    const output=await transcriber(audio,{
      language:'russian', task:'transcribe', chunk_length_s:25, stride_length_s:3,
      return_timestamps:false, do_sample:false, num_beams:3,
    });
    const text=String(output?.text || '').trim();
    if (!text) throw new Error('Речь не распознана.');
    self.postMessage({type:'result',id:message.id,text});
  } catch(error) {
    self.postMessage({type:'error',id:message.id,message:String(error?.message || error)});
  } finally { activeId=null; }
}
self.onmessage=event => { queue=queue.then(()=>handle(event.data)); };
