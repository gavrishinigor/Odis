// AudioWorklet runs on the audio rendering thread: no encoder, no compressed container.
// Send batches to the page and flush every remaining frame on an explicit Stop.
class ODISCaptureProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.block = new Float32Array(4096);
    this.count = 0;
    this.ready = false;
    this.stopped = false;
    this.port.onmessage = event => {
      if (event.data?.type === 'stop' && !this.stopped) {
        this.stopped = true;
        this.flush();
        this.port.postMessage({type:'finished'});
      }
    };
  }
  flush() {
    if(!this.count)return;
    const samples = this.block.slice(0,this.count);
    this.count = 0;
    this.port.postMessage({type:'samples',samples},[samples.buffer]);
  }
  process(inputs, outputs) {
    // Output silence rather than feeding the microphone back to the speaker.
    for (const channel of outputs[0] || []) channel.fill(0);
    if(this.stopped)return false;
    const channels=inputs[0];
    if(!channels?.[0]?.length)return true;
    if(!this.ready){this.ready=true;this.port.postMessage({type:'ready'});}
    for(let i=0;i<channels[0].length;i++){
      let sample=0;
      for(const channel of channels)sample+=channel[i]||0;
      this.block[this.count++]=sample/channels.length;
      if(this.count===this.block.length)this.flush();
    }
    return true;
  }
}
registerProcessor('odis-capture',ODISCaptureProcessor);
