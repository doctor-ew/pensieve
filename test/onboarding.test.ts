import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import type {IncomingMessage, ServerResponse} from 'node:http';
import type {CognitoAuth} from '../src/cognito.js';
import type {TeamRepository} from '../src/repositories.js';
import type {HostedSessions} from '../src/hosted-sessions.js';
import {createIdentityRoutes} from '../src/identity-routes.js';

const script=readFileSync(new URL('../web/team.js',import.meta.url),'utf8');
const html=readFileSync(new URL('../web/team.html',import.meta.url),'utf8');
class ElementStub {
  hidden=true; open=false; value=''; textContent=''; disabled=false; href='';
  children: ElementStub[]=[];
  append(...nodes:ElementStub[]){this.children.push(...nodes);if(this.value===''&&!nodes[0]?.disabled) this.value=nodes[0]?.value??'';}
  replaceChildren(){this.children=[];this.value='';}
  querySelector(){return new ElementStub();}
  focus(){}
}
type Reply={status?:number; body:unknown};
async function browser({search='',fragment='',options={loginUrl:'/auth/login',signupUrl:'/auth/signup',openSignup:true},signedIn=false,pools=[] as {id:string;name:string;visibility:string;role:string}[],invalidToken=false}={}){
  const elements=new Map<string,ElementStub>(), calls:string[]=[], storage=new Map<string,string>(); let sanitized='';
  const $=(id:string)=>{if(!elements.has(id))elements.set(id,new ElementStub());return elements.get(id)!;};
  const select=$('pools');
  // Model a platform select's selected value after options have been populated.
  const append=select.append.bind(select);
  select.append=(...nodes)=>{append(...nodes);Object.defineProperty(nodes[0],'value',{configurable:true,get(){return (this as any)._value??'';},set(v){(this as any)._value=v;if(!this.disabled&&select.value==='')select.value=v;}})};
  const mockReply=(path:string):Reply=>{
    if(path==='/signin-options')return {body:options};
    if(path==='/session')return invalidToken?{status:401,body:{error:'Invalid'}}:{body:{user:{name:'Fixture',id:'member'}}};
    if(path==='/me')return signedIn?{body:{user:{name:'Fixture',id:'member'},capabilities:{}}}:{status:401,body:{error:'Sign in'}};
    if(path==='/pools')return {body:{pools}};
    if(path.endsWith('/memories'))return {body:{memories:[]}};
    if(path.includes('/policy'))return {body:{effective:{},policies:{}}};
    if(path.endsWith('/members'))return {body:{members:[]}};
    if(path.endsWith('/shares'))return {body:{shares:[]}};
    return {status:401,body:{error:'Not signed in'}};
  };
  const document={getElementById:$,createElement:()=>new ElementStub(),querySelectorAll:()=>[],body:{classList:{add(){}}}};
  const sessionStorage={getItem:(key:string)=>storage.get(key),removeItem:(key:string)=>storage.delete(key)};
  const context=vm.createContext({document,sessionStorage,URLSearchParams,location:{pathname:'/',search,hash:fragment},history:{replaceState(_s:unknown,_t:string,path:string){sanitized=path;}},fetch:async (path:string)=>{
    const apiPath=path.replace('/api/team','');calls.push(apiPath);
    const result=mockReply(apiPath); return {ok:!result.status,status:result.status??200,json:async()=>result.body};
  }});
  vm.runInContext(script,context);
  // The script starts its async browser initialization without exporting a promise.
  for(let i=0;i<40;i++){if($('status').textContent)break;await new Promise<void>(resolve=>setImmediate(resolve));}
  assert.ok($('status').textContent,'initialization completed');
  return {$,calls,sanitized};
}
test('hosted email entry is primary, token flow is advanced and connector entry remains visible',async()=>{
  const page=await browser();
  assert.equal(page.$('customer-login').hidden,false);
  assert.equal(page.$('access-login').hidden,true);
  assert.equal(page.$('personal-login').open,false);
  assert.match(html,/<details id="personal-login">/);
  assert.match(html,/class="workspace-connect"><a href="\/connect">Connect your AI/);
  assert.match(html,/>Share snapshot<\/button>/);
  assert.ok(!page.calls.includes('/access-session'));
});
test('only the pool and supported action survive login and signup; fragment and tokens do not',async()=>{
  const page=await browser({search:'?pool=pool%2Fid&action=share&token=secret&returnTo=https%3A%2F%2Fevil.invalid'});
  const login=new URL(page.$('customer-login').href,'https://example.test');
  const signup=new URL(page.$('customer-signup').href,'https://example.test');
  assert.equal(login.pathname,'/auth/login');assert.equal(signup.pathname,'/auth/signup');
  assert.equal(login.searchParams.get('returnTo'),'/?pool=pool%2Fid&action=share');
  assert.equal(signup.searchParams.get('returnTo'),login.searchParams.get('returnTo'));
  assert.ok(!login.href.includes('secret')&&!login.href.includes('evil.invalid'));
});
test('token-only mode presents existing invitation and invalid fragments provide recovery without echo',async()=>{
  const local=await browser({options:{} as any});
  assert.equal(local.$('personal-login').open,true);
  const invalid=await browser({fragment:'#token=private-fixture',invalidToken:true});
  assert.equal(invalid.sanitized,'/');
  assert.equal(invalid.$('personal-login').open,true);
  assert.match(invalid.$('status').textContent,/Could not complete this invitation/);
  assert.ok(!invalid.$('status').textContent.includes('private-fixture'));
});
test('an unavailable requested pool never selects or fetches another pool',async()=>{
  const page=await browser({search:'?pool=unavailable&action=share',signedIn:true,pools:[{id:'existing',name:'Wrong pool',visibility:'shared',role:'writer'}]});
  assert.equal(page.$('pools').value,'');
  assert.equal(page.$('pool-tools').hidden,true);
  assert.match(page.$('status').textContent,/requested pool is unavailable/);
  assert.ok(!page.calls.some(path=>path.startsWith('/pools/existing/')));
});
test('an authorized deep link selects its pool and opens writer snapshot form',async()=>{
  const page=await browser({search:'?pool=existing&action=share',signedIn:true,pools:[{id:'existing',name:'Correct pool',visibility:'shared',role:'writer'}]});
  assert.equal(page.$('pools').value,'existing');
  assert.equal(page.$('pool-tools').hidden,false);
  assert.equal(page.$('share-panel').hidden,false);
  assert.equal(page.$('share-title').value,'Correct pool memories');
  assert.ok(page.calls.includes('/pools/existing/memories'));
});
test('invalid Cognito callback fails closed and offers a safe retry without reflecting callback data',async()=>{
  let accountCalls=0,sessionCalls=0,body='',code=0;let headers:Record<string,unknown>={};
  const routes=createIdentityRoutes({accessUser:async()=>{accountCalls++;throw Error('should not run');}} as unknown as TeamRepository,{
    ownerToken:'synthetic',publicUrl:'https://pensieve.example.test',emailReady:false,
    cognito:{complete:async()=>{throw Error('private-fixture-in-error');}} as unknown as CognitoAuth,
    sessionStore:{create:async()=>{sessionCalls++;throw Error('should not run');}} as unknown as HostedSessions
  },{body:async()=>({}),HttpError:class extends Error{constructor(_status:number,message:string){super(message);}}});
  const req={method:'GET',headers:{cookie:'pensieve_login='+'a'.repeat(64)}} as IncomingMessage;
  const res={writeHead(status:number,values:Record<string,unknown>){code=status;headers=values;return this;},end(value:string){body=value;return this;}} as unknown as ServerResponse;
  const handled=await routes.oauth(req,res,new URL('https://pensieve.example.test/auth/callback?code=synthetic-secret&state=synthetic-state&returnTo=https://evil.invalid'));
  assert.equal(handled,true);assert.equal(code,400);assert.equal(headers['Cache-Control'],'no-store');assert.equal(headers['Referrer-Policy'],'no-referrer');
  assert.match(body,/href="\/auth\/login">Try again/);
  assert.ok(!/private-fixture|synthetic-secret|synthetic-state|evil\.invalid/.test(body));
  assert.equal(accountCalls,0);assert.equal(sessionCalls,0);
});
