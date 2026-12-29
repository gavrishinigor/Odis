// The iOS wrapper exposes this capability only inside its bundled main page.
export function nativeVoiceAvailable(){return typeof globalThis.webkit?.messageHandlers?.odisSpeech?.postMessage==='function';}
export async function nativeVoice(action,fields={}){
  if(!nativeVoiceAvailable())throw new Error('Нативная диктовка доступна в приложении ODIS для iPhone.');
  return globalThis.webkit.messageHandlers.odisSpeech.postMessage({...fields,action});
}
export class NativeRecorder {
  constructor(){this.active=false;this.result=null;}
  async start(date,today){this.result=null;await nativeVoice('start',{date,today});this.active=true;}
  async stop(){try{this.result=await nativeVoice('stop');return this.result;}finally{this.active=false;}}
  cancel(){this.active=false;void nativeVoice('cancel').catch(()=>{});}
}
