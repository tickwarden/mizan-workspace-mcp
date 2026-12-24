import {Worker} from 'node:worker_threads';

/** One worker for a whole search. A pattern that hangs is stopped with its worker, not with the server. */
export class RegexSearch{
 constructor(pattern,flags){try{new RegExp(pattern,flags);}catch(e){throw new Error(`invalid_regex: ${e.message}`);}this.worker=new Worker(new URL('./regex-worker.js',import.meta.url),{workerData:{pattern,flags}});this.worker.on('error',()=>{});this.ready=this._next(10_000);this.ready.catch(()=>{});}
 _next(ms){return new Promise((resolve,reject)=>{const done=(settle,value)=>{clearTimeout(timer);this.worker.off('message',onMessage);this.worker.off('error',onError);settle(value);};const onMessage=x=>done(resolve,x),onError=e=>done(reject,e);const timer=setTimeout(()=>{this.close();done(reject,new Error('regex_time_budget_exceeded'));},ms);this.worker.on('message',onMessage);this.worker.on('error',onError);});}
 async match(text,limit,ms=500){return this._ask({text,limit},ms);}
 /** Every match with its place and the text that replaces it. */
 async replacements(text,template,limit=10_000,ms=1000){return this._ask({text,template,limit},ms);}
 async _ask(message,ms){await this.ready;const answer=this._next(ms);this.worker.postMessage(message);return answer;}
 close(){return this.worker.terminate();}
}
