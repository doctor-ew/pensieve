import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import type {IncomingMessage} from 'node:http';
import type {HostedSessions} from '../src/hosted-sessions.js';
import type {PoolInvitationService} from '../src/pool-invitations.js';
import {createPoolInviteRoutes} from '../src/pool-invite-routes.js';
test('Invitation transport requires origin, browser session and explicit POST; link verifier remains in fragment',async t=>{
 const verifier='a'.repeat(64),binding='b'.repeat(64),sessionToken='c'.repeat(64);let starts=0,accepts=0;
 const session={userId:'recipient',identity:{issuer:'fixture',subject:'fixture',email:'recipient@example.com'}};
 const service:PoolInvitationService={
  create:async()=>({id:'invite',email:'recipient@example.com',role:'reader',token:verifier,state:'pending',expiresAt:Date.now()+60000}),
  list:async()=>[],revoke:async()=>{},start:async token=>{assert.equal(token,verifier);starts++;return binding;},pending:async token=>token===binding,
  accept:async (pending,credential,identity)=>{assert.equal(pending,binding);assert.equal(credential,sessionToken);assert.deepEqual(identity,session);accepts++;return 'pool';}
 };
 const sessions={get:async(token:string)=>token===sessionToken?session:undefined} as HostedSessions;
 const body=async(req:IncomingMessage)=>{const chunks=[];for await(const chunk of req)chunks.push(chunk);return JSON.parse(Buffer.concat(chunks).toString());};
 const origin=new URL('https://pensieve.example.com'),route=createPoolInviteRoutes(service,sessions,origin,body),server=createServer(async(req,res)=>{if(!await route(req,res,new URL(req.url!,origin)))res.writeHead(404).end();});server.listen(0,'127.0.0.1');await once(server,'listening');t.after(()=>server.close());
 const address=server.address();assert.ok(address&&typeof address!=='string');const base='http://127.0.0.1:'+address.port;
 const request=(path:string,method='GET',data?:unknown,cookie='',sameOrigin=true)=>fetch(base+path,{method,headers:{...(sameOrigin?{Origin:origin.origin}:{}),...(cookie?{Cookie:cookie}:{}),...(data?{'Content-Type':'application/json'}:{})},...(data?{body:JSON.stringify(data)}:{})});
 assert.equal((await request('/api/team/pool-invitations/start')).status,401);
 assert.equal(starts,0);
 assert.equal((await request('/api/team/pool-invitations/start','POST',{token:verifier},'',false)).status,403);
 const started=await request('/api/team/pool-invitations/start','POST',{token:verifier});assert.equal(started.status,200);assert.match(started.headers.get('set-cookie')!,/HttpOnly; SameSite=Lax; Max-Age=3600; Secure/);assert.ok(!(await started.text()).includes(verifier));assert.equal(starts,1);
 assert.deepEqual(await (await request('/api/team/pool-invitations/pending','GET',undefined,'pensieve_pool_invite='+binding)).json(),{pending:true});assert.equal(accepts,0);
 assert.equal((await request('/api/team/pool-invitations/accept','POST',{},'pensieve_pool_invite='+binding)).status,401);
 const cookies='pensieve_pool_invite='+binding+'; pensieve_session='+sessionToken;
 assert.equal((await request('/api/team/pool-invitations/accept','POST',{},cookies,false)).status,403);
 assert.equal(accepts,0);
 const redeemed=await request('/api/team/pool-invitations/accept','POST',{},cookies);assert.deepEqual(await redeemed.json(),{poolId:'pool'});assert.match(redeemed.headers.get('set-cookie')!,/Max-Age=0/);assert.equal(accepts,1);
 const created=await request('/api/team/pools/pool/invitations','POST',{email:session.identity.email,role:'reader'},cookies);assert.equal(created.status,201);const invitation=await created.json();assert.equal(invitation.url,origin.href+'#pool-invite='+verifier);assert.equal(invitation.token,undefined);
});
