export const PCM_RATE=16000;
export function encodePcmWav(samples,rate=PCM_RATE){
  const bytes=new ArrayBuffer(44+samples.length*2), data=new DataView(bytes);
  const tag=(offset,value)=>{for(let i=0;i<value.length;i++)data.setUint8(offset+i,value.charCodeAt(i));};
  tag(0,'RIFF');data.setUint32(4,bytes.byteLength-8,true);tag(8,'WAVE');tag(12,'fmt ');
  data.setUint32(16,16,true);data.setUint16(20,1,true);data.setUint16(22,1,true);
  data.setUint32(24,rate,true);data.setUint32(28,rate*2,true);data.setUint16(32,2,true);data.setUint16(34,16,true);
  tag(36,'data');data.setUint32(40,samples.length*2,true);
  for(let i=0;i<samples.length;i++){const x=Math.max(-1,Math.min(1,samples[i]||0));data.setInt16(44+i*2,Math.round(x<0?x*32768:x*32767),true);}
  return new Blob([bytes],{type:'audio/wav'});
}
// For the app's own canonical WAV there is no codec or browser resampling step.
export function readPcmWav(bytes,rate=PCM_RATE){
  const v=new DataView(bytes);if(v.byteLength<44)return null;
  const tag=o=>String.fromCharCode(...new Uint8Array(bytes,o,4));
  if(tag(0)!=='RIFF'||tag(8)!=='WAVE'||tag(12)!=='fmt '||tag(36)!=='data'||
    v.getUint32(16,true)!==16||v.getUint16(20,true)!==1||v.getUint16(22,true)!==1||v.getUint16(34,true)!==16||
    v.getUint32(24,true)!==rate)return null;
  const len=v.getUint32(40,true);if(len%2||44+len>v.byteLength)return null;
  const out=new Float32Array(len/2);
  for(let i=0;i<out.length;i++)out[i]=v.getInt16(44+i*2,true)/32768;
  return out;
}
export function speechLevels(audio){
  let peak=0,squares=0;
  for(const x of audio){peak=Math.max(peak,Math.abs(x));squares+=x*x;}
  return {peak,rms:Math.sqrt(squares/Math.max(1,audio.length)),seconds:audio.length/PCM_RATE};
}
// Subtle DC removal and bounded level normalization, not aggressive denoising.
// Keep the original recording separately so no speech is lost by preprocessing.
export function conditionSpeech(audio){
  const raw=speechLevels(audio);
  if(raw.peak<.0015||raw.rms<.0002)throw new Error('В записи почти нет звука. Проверьте микрофон.');
  // The trained recognizer is most accurate on a normal, unmodified waveform.
  if(raw.rms>=.012&&raw.peak>=.08)return audio;
  const out=new Float32Array(audio.length);let prevX=0,prevY=0;
  for(let i=0;i<audio.length;i++){
    const x=Number.isFinite(audio[i])?audio[i]:0;
    const y=x-prevX+0.995*prevY;
    out[i]=y;prevX=x;prevY=y;
  }
  const {peak,rms}=speechLevels(out);
  if(peak<.0015||rms<.0002)throw new Error('В записи почти нет звука. Проверьте микрофон.');
  const gain=Math.min(3,0.98/Math.max(peak,.001),Math.max(1,.055/Math.max(rms,.001)));
  for(let i=0;i<out.length;i++)out[i]=Math.max(-1,Math.min(1,out[i]*gain));
  return out;
}
