import test from 'node:test';
import assert from 'node:assert/strict';
import {NativeRecorder,nativeVoiceAvailable,nativeVoice} from '../js/native-voice.js';
import {prepareUnifiedRecords} from '../js/core/assistant.js';
import {emptyState,applyUnifiedRecords,migrate} from '../js/core/store.js';
test('web browser has no privileged bridge',()=>assert.equal(nativeVoiceAvailable(),false));
test('native bridge: one button starts and stops, one record returned',async()=>{
  const calls=[];
  globalThis.webkit={messageHandlers:{odisSpeech:{postMessage:async message=>{
    calls.push(message);
    if(message.action==='stop') return {recordingId:'A',text:'Заметка на сегодня посмотреть фильмы 21:45',date:'2026-12-29',today:'2026-12-29'};
    return {ok:true};
  }}}};
  try {
    assert.equal(nativeVoiceAvailable(),true);
    const recorder=new NativeRecorder();
    await recorder.start('2026-12-29','2026-12-29');assert.equal(recorder.active,true);
    const result=await recorder.stop();assert.equal(recorder.active,false);
    const proposals=await prepareUnifiedRecords({text:result.text,today:result.today,selectedDate:result.date});
    const entry=applyUnifiedRecords(emptyState(),proposals,result.date,new Date(2026,11,29,21)).added[0];
    assert.deepEqual([entry.title,entry.due,entry.time],['Посмотреть фильмы','2026-12-29','21:45']);
    await nativeVoice('ack',{recordingId:result.recordingId});
    assert.deepEqual(calls.map(c=>c.action),['start','stop','ack']);
  } finally {delete globalThis.webkit;}
});
test('native bridge: failed speech preserves recording id for retry',async()=>{
  globalThis.webkit={messageHandlers:{odisSpeech:{postMessage:async message=>message.action==='stop'?{recordingId:'B',error:'Речь не распознана'}:{ok:true}}}};
  try {const recorder=new NativeRecorder();await recorder.start('2026-12-29','2026-12-29');const result=await recorder.stop();assert.equal(result.recordingId,'B');assert.equal(result.text,undefined);}
  finally {delete globalThis.webkit;}
});
test('native capture ledger survives migration and removes malformed input',()=>{
  const id='17087A9D-0000-4000-8000-000000000001';
  assert.deepEqual(migrate({...emptyState(),nativeVoiceIds:[id,id,'invalid',null]}).nativeVoiceIds,[id]);
  assert.deepEqual(migrate({...emptyState(),nativeVoiceIds:{}}).nativeVoiceIds,[]);
});
