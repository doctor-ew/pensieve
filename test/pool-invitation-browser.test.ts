import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {createServer as netServer} from 'node:net';
import {chromium,expect} from '@playwright/test';
import {TeamStore} from '../src/team-store.js';
import {ShareStore} from '../src/executive.js';
import {createTeamServer} from '../src/team-server.js';
import {CognitoAuth} from '../src/cognito.js';
import type {HostedSession} from '../src/hosted-sessions.js';
import type {PoolInvitationService,PoolInviteResult} from '../src/pool-invitations.js';
test('Hosted pool invitation creates local QR and requires explicit acceptance after browser sign-in',{timeout:60000},async()=>{
 const probe=netServer();await new Promise<void>(r=>probe.listen(0,'127.0.0.1',r));const addr=probe.address();assert.ok(addr&&typeof addr!=='string');await new Promise<void>(r=>probe.close(()=>r()));const base='http://127.0.0.1:'+addr.port;
 const store=new TeamStore(':memory:'),shares=new ShareStore(':memory:'),owner=store.createUser('Fixture owner'),pool=store.createPool(owner.user.id,'Fixture shared pool','shared'),sessions=new Map<string,HostedSession>();
 const identity={issuer:'https://cognito-idp.us-east-1.amazonaws.com/us-east-1_fixture',subject:'fixture-recipient',email:'fixture@example.com'};
 const cognito=new CognitoAuth({issuer:identity.issuer,clientId:'fixture',domain:'https://fixture.auth.us-east-1.amazoncognito.com',publicUrl:base},{put:async()=>{},take:async()=>undefined});
 cognito.complete=async()=>({identity,returnTo:'/'});
 let invite:PoolInviteResult|undefined,redeemed=false;const browserKey='b'.repeat(64);
 const service:PoolInvitationService={
  create:async(actor,poolId,email,role)=>{assert.equal(actor,owner.user.id);assert.equal(poolId,pool.id);assert.equal(email,identity.email);assert.equal(role,'reader');return invite={id:'fixture-id',token:'a'.repeat(64),email:identity.email,role:'reader',state:'pending',expiresAt:Date.now()+3600000};},
  list:async()=>invite?[invite]:[],revoke:async()=>{},start:async token=>{assert.equal(token,invite!.token);return browserKey;},pending:async binding=>binding===browserKey&&!redeemed,
  accept:async(binding,token,current)=>{assert.equal(binding,browserKey);assert.deepEqual(sessions.get(token),current);assert.equal(current.identity?.email,identity.email);assert.equal(redeemed,false);redeemed=true;store.grantMember(owner.user.id,pool.id,current.userId,'reader');return pool.id;}
 };
 const server=createTeamServer(store,{ownerToken:'x'.repeat(40),publicUrl:base,shareStore:shares,cognito,poolInvitations:service,sessionStore:{create:async(userId,identity)=>{const key=randomBytes(32).toString('hex');sessions.set(key,{userId,identity});return key;},get:async key=>sessions.get(key),destroy:async key=>{sessions.delete(key);},revokeUser:async()=>{},linkIdentity:async()=>{throw Error('unused');}}});
 await new Promise<void>(r=>server.listen(addr.port,'127.0.0.1',r));const browser=await chromium.launch({headless:true});
 try{
  const ownerPage=await browser.newPage();await ownerPage.goto(base+'/#token='+owner.token);await expect(ownerPage.locator('#status')).toHaveText('Ready');
  await ownerPage.getByText('Pool access · ongoing collaboration',{exact:true}).click();await ownerPage.locator('#pool-invite-email').fill(identity.email);const created=ownerPage.waitForResponse(r=>r.url().endsWith('/invitations')&&r.request().method()==='POST');await ownerPage.locator('#pool-invite-create button').click();const result=await (await created).json();assert.match(result.url,/#pool-invite=[a-f0-9]{64}$/);
  await expect(ownerPage.locator('#pool-invite-result canvas')).toBeVisible();
  assert.ok(await ownerPage.locator('#pool-invite-result canvas').evaluate((c:HTMLCanvasElement)=>c.width>200&&c.getContext('2d')!.getImageData(0,0,1,1).data[0]===255));
  const recipient=await browser.newPage();await recipient.goto(result.url);await expect(recipient.locator('#pool-invite-panel')).toBeVisible();await expect(recipient.locator('#pool-invite-accept')).toBeHidden();assert.equal(new URL(recipient.url()).hash,'');assert.equal(redeemed,false);
  await recipient.goto(base+'/auth/callback?code=fixture&state=fixture');await expect(recipient.locator('#pool-invite-accept')).toBeVisible();assert.equal(redeemed,false);
  await recipient.locator('#pool-invite-accept').click();await expect(recipient.locator('#destination')).toContainText('Your role: reader');assert.equal(redeemed,true);assert.equal(new URL(recipient.url()).searchParams.get('pool'),pool.id);
 }finally{await browser.close();await new Promise<void>(r=>server.close(()=>r()));store.close();shares.close();}
});
