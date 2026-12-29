import { mono16k } from './local-asr.js';
import { encodePcmWav, PCM_RATE } from './pcm-audio.js';
import { Recorder, voiceSupported } from './voice.js';
export function pcmCaptureSupported(){
  const C=globalThis.AudioContext||globalThis.webkitAudioContext;
  return Boolean(C&&globalThis.AudioWorkletNode&&globalThis.navigator?.mediaDevices?.getUserMedia);
}
export const captureSupported=()=>pcmCaptureSupported()||voiceSupported();
export class PCMRecorder {
  constructor({onEnd=()=>{},Context=globalThis.AudioContext||globalThis.webkitAudioContext,
    Node=globalThis.AudioWorkletNode,getUserMedia=options=>navigator.mediaDevices.getUserMedia(options)}={}){
    this.onEnd=onEnd;this.Context=Context;this.Node=Node;this.getUserMedia=getUserMedia;this.result=null;this.active=false;
  }
  async start(){
    this.result=null;this.chunks=[];this.active=false;this.stopping=false;this.failure=null;
    // Construct and resume in the tap's activation. Safari may use its own
    // hardware sample rate; use the actual rate, never assume it's 16 kHz.
    try{this.context=new this.Context({sampleRate:PCM_RATE});}catch{this.context=new this.Context();}
    const ctx=this.context;
    void ctx.resume().catch(()=>{});
    try{
      this.stream=await this.getUserMedia({audio:{channelCount:1,echoCancellation:true,noiseSuppression:true,autoGainControl:true},video:false});
      await ctx.audioWorklet.addModule(new URL('./pcm-worklet.js',import.meta.url));
      this.node=new this.Node(ctx,'odis-capture',{numberOfInputs:1,numberOfOutputs:1,outputChannelCount:[1],channelCount:1});
      this.source=ctx.createMediaStreamSource(this.stream);
      const node=this.node;
      const ready=new Promise((resolve,reject)=>{
        this.readyTimer=setTimeout(()=>reject(new Error('Микрофон не начал отдавать PCM.')),3000);
        node.port.onmessage=e=>{
          if(this.node!==node||this.result!==null)return;
          const m=e.data;
          if(m.type==='ready'){clearTimeout(this.readyTimer);this.active=true;resolve();}
          else if(m.type==='samples'&&m.samples instanceof Float32Array)this.chunks.push(m.samples);
          else if(m.type==='finished')this.finish();
        };
      });
      this.promise=new Promise(resolve=>{this.resolve=resolve;});
      this.startedAt=Date.now();
      this.source.connect(node);node.connect(ctx.destination);
      this.stream.getAudioTracks().forEach(track=>track.addEventListener('ended',()=>{if(this.active&&!this.stopping){this.failure='Микрофон был прерван.';void this.stop();}},{once:true}));
      void ctx.resume().catch(()=>{});
      await ready;
    }catch(e){this.release();throw e;}
  }
  stop(){
    if(this.result!==null)return Promise.resolve(this.result);
    if(!this.node)return Promise.resolve(null);
    if(this.stopping)return this.promise;
    this.stopping=true;
    this.stopTimer=setTimeout(()=>{this.failure||='Микрофон не подтвердил окончание записи.';this.finish();},1200);
    try{this.node.port.postMessage({type:'stop'});}catch{this.failure||='Микрофон прервался.';this.finish();}
    return this.promise;
  }
  finish(){
    if(this.result!==null)return;
    clearTimeout(this.stopTimer);
    const n=this.chunks.reduce((a,c)=>a+c.length,0), joined=new Float32Array(n);
    let offset=0;for(const c of this.chunks){joined.set(c,offset);offset+=c.length;}
    const samples=n ? mono16k({length:n,numberOfChannels:1,sampleRate:this.context.sampleRate,getChannelData:()=>joined}) : new Float32Array();
    const blob=samples.length?encodePcmWav(samples):new Blob([],{type:'audio/wav'});
    this.result={blob,ms:Math.round(samples.length/PCM_RATE*1000),partial:Boolean(this.failure||!this.stopping),...(this.failure?{error:this.failure}:{})};
    this.resolve?.(this.result);this.release();this.onEnd(this.result);
  }
  cancel(){this.release();}
  release(){
    clearTimeout(this.readyTimer);clearTimeout(this.stopTimer);
    this.active=false;
    const node=this.node;this.node=null;if(node){node.port.onmessage=null;try{node.disconnect();node.port.close();}catch{}}
    try{this.source?.disconnect();}catch{}this.source=null;
    const stream=this.stream;this.stream=null;stream?.getTracks().forEach(t=>t.stop());
    const ctx=this.context;this.context=null;if(ctx)void ctx.close().catch(()=>{});
    this.chunks=[];
  }
}
export class AdaptiveRecorder {
  constructor({onEnd=()=>{},pcm=()=>new PCMRecorder({onEnd}),fallback=()=>new Recorder({onEnd}),supported=pcmCaptureSupported}={}){
    this.pcm=pcm;this.fallback=fallback;this.supported=supported;this.recorder=null;
  }
  get active(){return Boolean(this.recorder?.active);}
  get result(){return this.recorder?.result??null;}
  async start(){
    if(this.supported()){
      this.recorder=this.pcm();
      try{await this.recorder.start();return;}catch(e){
        this.recorder.cancel();
        if(['NotAllowedError','SecurityError','NotFoundError','NotReadableError'].includes(e?.name))throw e;
      }
    }
    this.recorder=this.fallback();await this.recorder.start();
  }
  stop(){return this.recorder?.stop()??Promise.resolve(null);}
  cancel(){this.recorder?.cancel();}
}
