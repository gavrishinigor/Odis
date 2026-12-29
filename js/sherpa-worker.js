// Classic worker. Both WebAssembly and models are hosted on ODIS only.
const base = new URL('../asr/assets/', self.location.href);
const local = path => {
  const url = new URL(path,base);
  if(url.origin!==self.location.origin)throw new Error('Недопустимый источник модели.');
  return url.href;
};
const originalFetch=self.fetch.bind(self);
self.fetch=(input,options)=>{
  const url=new URL(typeof input==='string'?input:input.url||input.href,self.location.href);
  if(url.origin!==self.location.origin)return Promise.reject(Error('Внешние запросы распознавания отключены.'));
  return originalFetch(input,options);
};
importScripts(local('sherpa/sherpa-onnx-wasm-web.js'),local('sherpa/sherpa-onnx-asr.js'));
let recognizer=null, module=null, activeEngine=null;
let queue=Promise.resolve();
function progress(id, status, extra={}){self.postMessage({id,type:'progress',progress:{status,...extra}});}
async function getBytes(path,id,pct,expectedSize){
  const response=await fetch(local(path));
  if(!response.ok)throw Error('Файл модели недоступен: '+path);
  const size=expectedSize || (!response.headers.get('Content-Encoding') ? Number(response.headers.get('Content-Length')) : 0);
  if(!response.body||!Number.isSafeInteger(size)||size<=0)return new Uint8Array(await response.arrayBuffer());
  const output=new Uint8Array(size),reader=response.body.getReader();
  let offset=0;
  for(;;){
    const {done,value}=await reader.read();if(done)break;
    if(offset+value.length>size)throw Error('Повреждён файл модели.');
    output.set(value,offset);offset+=value.length;
    if(pct)progress(id,'progress',{progress:Math.round(pct(offset/size))});
  }
  if(offset!==size)throw Error('Файл модели загружен не полностью.');
  return output;
}
async function prepare(engine,id){
  if(recognizer&&activeEngine===engine)return;
  if(recognizer)throw Error('Для переключения модели перезапустите распознаватель.');
  progress(id,'loading',{engine});
  module=await SherpaOnnx({locateFile:p=>local('sherpa/'+p),print:()=>{},printErr:()=>{}});
  let opts,files=[];
  const put=(name,bytes)=>{module.FS.createDataFile('/',name,bytes,true,false,true);files.push(name);};
  if(engine==='gigaam'){
    const size=240292341, bytes=new Uint8Array(size);
    let offset=0;
    for(let i=0;i<4;i++){
      const expected=Math.min(67108864,size-offset);
      const part=await getBytes('gigaam/model.part'+i,id,p=>(offset+p*expected)/size*100,expected);
      bytes.set(part,offset);offset+=part.length;
    }
    if(offset!==size)throw Error('Размер модели не совпадает.');
    put('model.onnx',bytes);
    put('tokens.txt',await getBytes('gigaam/tokens.txt',id));
    opts={featConfig:{sampleRate:16000,featureDim:64},modelConfig:{nemoCtc:{model:'model.onnx'}}};
  }else{
    for(const [i,file] of ['encoder.int8.onnx','decoder.onnx','joiner.int8.onnx','tokens.txt'].entries()){
      put(file,await getBytes('zipformer/'+file,id,p=>(i+p)*25));
    }
    opts={featConfig:{sampleRate:16000,featureDim:80},modelConfig:{transducer:{encoder:'encoder.int8.onnx',decoder:'decoder.onnx',joiner:'joiner.int8.onnx'}}};
  }
  progress(id,'initializing',{engine});
  recognizer=new OfflineRecognizer({...opts,modelConfig:{...opts.modelConfig,tokens:'tokens.txt',numThreads:1,provider:'cpu',debug:0},decodingMethod:'greedy_search'},module);
  for(const f of files)module.FS.unlink('/'+f);
  activeEngine=engine;
  progress(id,'ready',{engine});
}
function cutLong(audio){
  // GigaAM is an utterance model. Limit long utterances to 25s, cutting
  // close to a quiet interval rather than omitting or duplicating samples.
  const parts=[];let start=0;
  while(audio.length-start>400000){
    let cut=start+400000,best=Infinity;
    for(let pos=start+320000;pos<=start+400000-1600;pos+=1600){
      let energy=0;for(let i=pos;i<pos+1600;i++)energy+=audio[i]*audio[i];
      if(energy<best){best=energy;cut=pos+800;}
    }
    parts.push(audio.subarray(start,cut));start=cut;
  }
  parts.push(audio.subarray(start));return parts;
}
async function handle(message){
  const {id,engine='gigaam',type,audio}=message;
  let stage='loading';
  try{
    await prepare(engine,id);
    if(type==='prefetch'){self.postMessage({id,type:'ready',engine});return;}
    stage='transcribing';progress(id,'transcribing',{engine});
    const texts=[];
    for(const part of cutLong(audio)){
      if(part.length<1600)continue;
      const stream=recognizer.createStream();
      try{stream.acceptWaveform(16000,part);recognizer.decode(stream);const text=recognizer.getResult(stream).text;if(text?.trim())texts.push(text.trim());}
      finally{stream.free();}
    }
    const text=texts.join(' ').trim();
    if(!text){self.postMessage({id,type:'error',stage:'empty',message:'Речь не распознана. Аудио сохранено для повтора.'});return;}
    self.postMessage({id,type:'result',text,engine});
  }catch(error){self.postMessage({id,type:'error',stage,message:String(error?.message||error)});}
}
self.onmessage=event=>{queue=queue.then(()=>handle(event.data));};
