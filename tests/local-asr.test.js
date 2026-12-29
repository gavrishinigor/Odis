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
test('worker receives uncompressed PCM, keeps persistent worker across recordings',async()=>{
  const calls=[];
  class Worker{
    postMessage(m,transfer){calls.push([m,transfer]);queueMicrotask(()=>this.onmessage({data:{id:m.id,type:m.type==='prefetch'?'ready':'result',text:'Купить хлеб',engine:m.engine}}))}
  }
  let workers=0;const asr=createLocalAsr({workerFactory:()=>{workers++;return new Worker()},decode:async()=>Float32Array.from({length:16000},(_,i)=>.2*Math.sin(i*.05)),timeoutMs:1000});
  await asr.prefetch();
  assert.equal(await asr.transcribe(new Blob(['audio'])),'Купить хлеб');
  assert.equal(workers,1);assert.equal(calls[1][0].engine,'gigaam');
  assert.ok(calls[1][0].audio instanceof Float32Array);
  assert.equal(calls[1][1][0],calls[1][0].audio.buffer);
});
test('failed main model falls back to compact same-origin worker, not external ASR',async()=>{
  const calls=[];let terminated=0;
  class Worker{
    postMessage(m){calls.push(m.engine);queueMicrotask(()=>this.onmessage({data:m.engine==='gigaam'?{id:m.id,type:'error',stage:'loading',message:'memory'}:{id:m.id,type:'result',text:'Повтор успешен'}}))}
    terminate(){terminated++}
  }
  const asr=createLocalAsr({workerFactory:()=>new Worker(),decode:async()=>Float32Array.from({length:16000},(_,i)=>.2*Math.sin(i*.05)),timeoutMs:1000});
  const progress=[];assert.equal(await asr.transcribe(new Blob(['audio']),{onProgress:p=>progress.push(p.status)}),'Повтор успешен');
  assert.deepEqual(calls,['gigaam','zipformer']);assert.equal(terminated,1);assert.ok(progress.includes('fallback'));
});
test('empty or silent recording is not turned into hallucinated data',async()=>{
  const asr=createLocalAsr({workerFactory:()=>{throw Error('must not start')},decode:async()=>new Float32Array(16000)});
  await assert.rejects(asr.transcribe(new Blob(['silent'])),/почти нет звука/);
});
