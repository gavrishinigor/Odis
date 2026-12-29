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
test('Worker получает только PCM через Transferable; прогресс и текст возвращаются локально',async()=>{
  const calls=[];
  class FakeWorker{
    postMessage(message,transfer){
      calls.push({message,transfer});
      queueMicrotask(()=>{
        this.onmessage({data:{type:'progress',id:message.id,progress:{status:'progress',progress:60}}});
        this.onmessage({data:{type:message.type==='prefetch'?'ready':'result',id:message.id,text:'  Купить хлеб  '}});
      });
    }
  }
  const asr=createLocalAsr({workerFactory:()=>new FakeWorker(),decode:async()=>new Float32Array([0.25,0.5]),timeoutMs:1000});
  const progress=[];
  await asr.prefetch({onProgress:p=>progress.push(p.status)});
  const text=await asr.transcribe(new Blob(['audio']),{onProgress:p=>progress.push(p.status)});
  assert.equal(text,'Купить хлеб');
  assert.deepEqual(progress,['progress','decode','model','progress']);
  assert.equal(calls[0].message.type,'prefetch');
  assert.equal(calls[1].message.type,'transcribe');
  assert.ok(calls[1].message.audio instanceof Float32Array);
  assert.equal(calls[1].transfer[0],calls[1].message.audio.buffer);
});
test('сбой Worker сбрасывает движок; повтор может использовать тот же Blob',async()=>{
  let attempts=0;
  class Worker{
    postMessage(message){
      queueMicrotask(()=>{
        if(attempts===1)this.onerror({message:'local engine failed'});
        else this.onmessage({data:{type:'result',id:message.id,text:'Повтор успешен'}});
      });
    }
    terminate(){}
  }
  const asr=createLocalAsr({workerFactory:()=>{attempts++;return new Worker();},decode:async()=>new Float32Array([1]),timeoutMs:1000});
  const blob=new Blob(['audio']);
  await assert.rejects(asr.transcribe(blob),/local engine failed/);
  assert.equal(await asr.transcribe(blob),'Повтор успешен');
  assert.equal(attempts,2);
  assert.equal(blob.size,5);
});
