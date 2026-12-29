import test from 'node:test';
import assert from 'node:assert/strict';
import {encodePcmWav,readPcmWav,conditionSpeech,speechLevels} from '../js/pcm-audio.js';
import {AdaptiveRecorder} from '../js/pcm-recorder.js';
test('raw signed mono 16 kHz WAV preserves the waveform and sample count',async()=>{
  const samples=Float32Array.from({length:16123},(_,i)=>.75*Math.sin(i*.1));
  const blob=encodePcmWav(samples);assert.equal(blob.type,'audio/wav');
  const result=readPcmWav(await blob.arrayBuffer());assert.equal(result.length,samples.length);
  assert.ok(result.every((x,i)=>Math.abs(x-samples[i])<.00007));
});
test('quiet voice is enhanced without overshooting and DC silence is rejected',()=>{
  const quiet=Float32Array.from({length:16000},(_,i)=>.01*Math.sin(i*.1));
  const conditioned=conditionSpeech(quiet);assert.ok(speechLevels(conditioned).rms>speechLevels(quiet).rms*2);
  assert.throws(()=>conditionSpeech(new Float32Array(16000)),/почти нет звука/);
});
test('fallback from unavailable AudioWorklet uses MediaRecorder without extra confirmation',async()=>{
  let cancelled=0,started=0;
  const r=new AdaptiveRecorder({supported:()=>true,pcm:()=>({start:async()=>{throw Error('worklet unsupported')},cancel:()=>cancelled++}),fallback:()=>({start:async()=>started++,active:true,stop:async()=>({blob:new Blob(['audio'])})})});
  await r.start();assert.equal(cancelled,1);assert.equal(started,1);assert.equal(r.active,true);
  assert.ok((await r.stop()).blob.size);
});
test('microphone permission denial is not retried through another engine',async()=>{
  const r=new AdaptiveRecorder({supported:()=>true,pcm:()=>({start:async()=>{const e=Error('denied');e.name='NotAllowedError';throw e},cancel:()=>{}}),fallback:()=>{throw Error('must not fallback')}});
  await assert.rejects(r.start(),/denied/);
});
