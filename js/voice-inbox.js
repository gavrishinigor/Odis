// Private, on-device recovery queue. Only pending (not successfully saved) audio
// is persisted. The most recent recording can be replayed during this session.
let database, lastCapture=null;
function db(){
  if(!globalThis.indexedDB)return Promise.resolve(null);
  if(!database)database=new Promise(resolve=>{
    let request;
    try{request=indexedDB.open('odis-voice-inbox',1);}catch{return resolve(null);}
    const timer=setTimeout(()=>resolve(null),3000);
    request.onupgradeneeded=()=>request.result.createObjectStore('pending',{keyPath:'id'});
    request.onsuccess=()=>{clearTimeout(timer);resolve(request.result)};
    request.onerror=request.onblocked=()=>{clearTimeout(timer);resolve(null)};
  });
  return database;
}
async function transaction(mode,operation){
  const database=await db();if(!database)return null;
  return new Promise(resolve=>{
    try{const tx=database.transaction('pending',mode);const request=operation(tx.objectStore('pending'));
      tx.oncomplete=()=>resolve(request?.result??true);tx.onabort=tx.onerror=()=>resolve(null);
    }catch{resolve(null)}
  });
}
export const savePending=entry=>transaction('readwrite',store=>store.put(entry));
export const removePending=id=>id?transaction('readwrite',store=>store.delete(id)):Promise.resolve(null);
export const listPending=async()=>await transaction('readonly',store=>store.getAll())||[];
export function rememberVoice(entry){lastCapture={...entry};}
export function lastVoice(){return lastCapture;}
