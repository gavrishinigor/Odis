import test from 'node:test';
import assert from 'node:assert/strict';
import {mono16k,decodeRecordedAudio,createLocalAsr} from '../js/local-asr.js';

const makeBuffer=(sampleRate,channels)=>({sampleRate,length:channels[0].length,numberOfChannels:channels.length,getChannelData:i=>new Float32Array(channels[i])});
test('локальный движок: downmix стерео в моно и пересчёт 48kHz в 16kHz',()=>{
  const input=makeBuffer(48000,[[1,1,1,-1,-1,-1],[0,0,0,0,0,0]]);
  const out=mono16k(input);
  assert.equal(out.length,2);
  assert.deepEqual(Array.from(out),[0.5,-0.5]);
});
test('локальный декодер: запасной AudioContext, если Safari OfflineAudioContext не декодирует',async()=>{
  class BrokenOffline { decodeAudioData(){throw new Error('not supported');} }
  let closed=0;
  class Live { decodeAudioData(){return Promise.resolve(makeBuffer(16000,[[0.25,0.5]]));} async close(){closed++;} }
  const result=await decodeRecordedAudio(new Blob(['audio']),{OfflineContext:BrokenOffline,LiveContext:Live});
  assert.deepEqual(Array.from(result),[0.25,0.5]);
  assert.equal(closed,1);
});
test('Vosk: сегменты до паузы и после неё сохраняются, модель загружается один раз',async()=>{
  let loads=0, removes=0;
  class Recognizer{
    constructor(){this.handlers={};this.n=0;}
    on(type,fn){this.handlers[type]=fn}
    acceptWaveformFloat(pcm,rate){
      assert.equal(rate,16000);assert.ok(pcm instanceof Float32Array);
      this.n++;
      queueMicrotask(()=>this.n===1?this.handlers.result({result:{text:'Купить хлеб'}}):this.handlers.partialresult({result:{partial:'и молоко'}}));
    }
    retrieveFinalResult(){queueMicrotask(()=>this.handlers.result({result:{text:'и молоко'}}))}
    remove(){removes++}
  }
  const asr=createLocalAsr({modelLoader:async()=>{loads++;return {KaldiRecognizer:Recognizer}},decode:async()=>new Float32Array(20000).fill(.25),timeoutMs:1000});
  await asr.prefetch();
  assert.equal(await asr.transcribe(new Blob(['audio'])),'Купить хлеб и молоко');
  assert.equal(loads,1);assert.equal(removes,1);
});
test('Vosk: ошибка сбрасывает модель, а запись доступна повторно',async()=>{
  let attempts=0,terminated=0;
  class Recognizer{
    constructor(){this.handlers={}}
    on(type,fn){this.handlers[type]=fn}
    acceptWaveformFloat(){queueMicrotask(()=>attempts===1?this.handlers.error({error:'local engine failed'}):this.handlers.partialresult({}))}
    retrieveFinalResult(){queueMicrotask(()=>this.handlers.result({result:{text:'Повтор успешен'}}))}
    remove(){}
  }
  const asr=createLocalAsr({modelLoader:async()=>{attempts++;return {KaldiRecognizer:Recognizer,terminate(){terminated++}}},decode:async()=>new Float32Array(16000).fill(.2),timeoutMs:1000});
  const blob=new Blob(['audio']);
  await assert.rejects(asr.transcribe(blob),/local engine failed/);
  assert.equal(await asr.transcribe(blob),'Повтор успешен');
  assert.equal(attempts,2);assert.equal(terminated,1);assert.equal(blob.size,5);
});
