/**
 * Hosted ongoing-membership invitations.
 * Random verifiers are hashed at rest, never placed in a server-visible URL, and
 * require a current verified Cognito browser session to redeem.
 */
import {createHash,randomBytes,randomUUID} from 'node:crypto';
import {UpdateCommand} from '@aws-sdk/lib-dynamodb';
import {AwsDatabase,conditionalFailure,type AwsItem,type AwsWrite} from './aws-db.js';
import {emailAddress} from './executive.js';
export class PoolInviteError extends Error {constructor(readonly status:number,message:string){super(message);}}
import type {HostedSession} from './hosted-sessions.js';
import type {DeliveryStatus,InvitationMessage} from './delivery.js';
const digest=(value:string)=>createHash('sha256').update(value).digest('hex');
const opaque=()=>randomBytes(32).toString('hex');
const isOpaque=(value:unknown):value is string=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
const isId=(value:string)=>/^[a-f0-9-]{36}$/.test(value);
const userKey=(id:string)=>'USER#'+id;
const poolKey=(id:string)=>'POOL#'+id;
interface InviteRow extends AwsItem {
  id:string; pool:string; creator:string; email:string; role:'reader'|'writer';
  state:'pending'|'revoked'|'redeemed'; createdAt:number; expiresAt:number; version:number; ttl:number;
}
export interface PoolInviteSummary {id:string;email:string;role:'reader'|'writer';state:InviteRow['state']|'expired';expiresAt:number}
export interface PoolInviteResult extends PoolInviteSummary {token:string}
const unavailable=()=>new PoolInviteError(403,'Invitation unavailable. Ask the pool owner for a new invitation.');
const summary=(invite:InviteRow,now:number):PoolInviteSummary=>({id:invite.id,email:invite.email,role:invite.role,state:invite.state==='pending'&&invite.expiresAt<=now?'expired':invite.state,expiresAt:invite.expiresAt});
/** Only the AWS hosted mode enables this feature; other storage modes retain member-ID grants. */
export interface PoolInvitationService {
 create(actor:string,pool:string,email:unknown,role:unknown):Promise<PoolInviteResult>;
 list(actor:string,pool:string):Promise<PoolInviteSummary[]>;
 revoke(actor:string,pool:string,id:string):Promise<void>;
 start(token:unknown):Promise<string>;
 pending(binding:string):Promise<boolean>;
 accept(binding:string,sessionToken:string,session:HostedSession):Promise<string>;
 send?(actor:string,pool:string,invite:PoolInviteResult,url:string):Promise<DeliveryStatus>;
}
export class AwsPoolInvitations implements PoolInvitationService {
 constructor(private readonly db:AwsDatabase,private readonly mail?:(actor:string,pool:string,invite:PoolInviteResult,message:InvitationMessage)=>Promise<DeliveryStatus>,private readonly now=Date.now){}
 private async activeOwner(actor:string,pool:string):Promise<AwsWrite[]> {
  if(!isId(pool))throw unavailable();
  const p=await this.db.get(poolKey(pool),'META'),member=await this.db.get(poolKey(pool),'MEMBER#'+actor),user=await this.db.get(userKey(actor),'META');
  if(!user?.active||p?.visibility!=='shared'||p.owner!==actor||member?.role!=='owner')throw unavailable();
  return [
   this.db.check(userKey(actor),'META','active=:yes AND version=:v',{':yes':true,':v':user.version}),
   this.db.check(poolKey(pool),'META','version=:v',{':v':p.version}),
   this.db.check(poolKey(pool),'MEMBER#'+actor,'version=:v',{':v':member.version})
  ];
 }
 async create(actor:string,pool:string,recipient:unknown,role:unknown):Promise<PoolInviteResult>{
  const email=emailAddress(recipient);
  if(role!=='reader'&&role!=='writer')throw Error('Invalid invitation role');
  const actions=await this.activeOwner(actor,pool);await this.rate('create#'+actor,25);const id=randomUUID(),token=opaque(),now=this.now(),expiresAt=now+48*3600000,ttl=Math.ceil((expiresAt+86400000)/1000);
  const row:InviteRow={pk:poolKey(pool),sk:'INVITE#'+id,id,pool,creator:actor,email,role,state:'pending',createdAt:now,expiresAt,version:1,ttl};
  await this.db.transact([...actions,this.db.putAction(row,'attribute_not_exists(pk)'),this.db.putAction({pk:'POOL-INVITE#'+digest(token),sk:'META',pool,id,expiresAt,ttl},'attribute_not_exists(pk)')]);
  return {...summary(row,now),token};
 }
 async list(actor:string,pool:string):Promise<PoolInviteSummary[]>{
  await this.activeOwner(actor,pool);
  const rows:InviteRow[]=[];let cursor:string|undefined;do{const page=await this.db.query<InviteRow>(poolKey(pool),{prefix:'INVITE#',limit:100,after:cursor});rows.push(...page.items);cursor=page.cursor;}while(cursor&&rows.length<1000);
  await this.activeOwner(actor,pool);
  return rows.map(row=>summary(row,this.now()));
 }
 async revoke(actor:string,pool:string,id:string):Promise<void>{
  if(!isId(id))throw unavailable();
  const actions=await this.activeOwner(actor,pool),row=await this.db.get<InviteRow>(poolKey(pool),'INVITE#'+id);
  if(!row||row.state!=='pending')throw unavailable();
  try{await this.db.transact([...actions,this.db.putAction({...row,state:'revoked',version:row.version+1},'version=:v',{':v':row.version})]);}
  catch(e){if(conditionalFailure(e))throw unavailable();throw e;}
 }
 private async rate(key:string,max:number):Promise<void>{const now=this.now();try{await this.db.client.send(new UpdateCommand({TableName:this.db.table,Key:{pk:'POOL-INVITE-RATE#'+digest(key),sk:String(Math.floor(now/60000))},UpdateExpression:'SET #ttl = :ttl ADD #n :one',ConditionExpression:'attribute_not_exists(#n) OR #n < :max',ExpressionAttributeNames:{'#n':'count','#ttl':'ttl'},ExpressionAttributeValues:{':ttl':Math.ceil((now+180000)/1000),':one':1,':max':max}}));}catch(e){if(conditionalFailure(e))throw new PoolInviteError(429,'Invitation capacity reached; try again shortly.');throw e;}}
 async start(token:unknown):Promise<string>{
  // This never creates membership, and returns no recipient/pool information.
  if(!isOpaque(token))throw unavailable();await this.rate('start#global',500);await this.rate('start#'+digest(token),10);
  const row=await this.db.get('POOL-INVITE#'+digest(token),'META');
  if(!row||Number(row.expiresAt)<=this.now())throw unavailable();
  const invite=await this.db.get<InviteRow>(poolKey(String(row.pool)),'INVITE#'+String(row.id));
  if(!invite||invite.state!=='pending'||invite.expiresAt<=this.now())throw unavailable();
  const browser=opaque(),expiresAt=Math.min(invite.expiresAt,this.now()+3600000);
  await this.db.put({pk:'POOL-INVITE-BROWSER#'+digest(browser),sk:'META',pool:invite.pool,id:invite.id,expiresAt,ttl:Math.ceil(expiresAt/1000)},'attribute_not_exists(pk)');
  return browser;
 }
 async pending(binding:string):Promise<boolean>{
  if(!isOpaque(binding))return false;
  const row=await this.db.get('POOL-INVITE-BROWSER#'+digest(binding),'META');
  return !!row&&Number(row.expiresAt)>this.now();
 }
 async accept(binding:string,sessionToken:string,session:HostedSession):Promise<string>{
  if(!isOpaque(binding)||!isOpaque(sessionToken)||!session.identity)throw new PoolInviteError(401,'Sign in with your invited verified email first.');
  const pendingPk='POOL-INVITE-BROWSER#'+digest(binding),pending=await this.db.get(pendingPk,'META');
  if(!pending||Number(pending.expiresAt)<=this.now())throw unavailable();
  const pool=String(pending.pool),invite=await this.db.get<InviteRow>(poolKey(pool),'INVITE#'+String(pending.id)),recipient=session.userId;
  if(!invite||invite.state!=='pending'||invite.expiresAt<=this.now())throw unavailable();
  if(emailAddress(session.identity.email)!==invite.email)throw new PoolInviteError(403,'Use the verified email that received this invitation. Sign out and try the invited account.');
  if(recipient===invite.creator)throw unavailable();
  const authority=await this.activeOwner(invite.creator,pool),user=await this.db.get(userKey(recipient),'META'),existing=await this.db.get(poolKey(pool),'MEMBER#'+recipient),sessionPk='SESSION#'+digest(sessionToken);
  if(!user?.active)throw unavailable();
  // An invitation must never replace an existing owner or silently change an existing role.
  if(existing&&existing.role!==invite.role)throw new PoolInviteError(409,'You already have different pool access. Ask the owner to review your membership.');
  const identityPk='IDENTITY#'+digest(JSON.stringify([session.identity.issuer,session.identity.subject]));
  const actions:AwsWrite[]=[...authority,
   this.db.check(identityPk,'META','actor=:actor',{':actor':recipient}),
   this.db.check(sessionPk,'META','actor=:actor AND expiresAt>:now AND epoch=:epoch',{':actor':recipient,':now':this.now(),':epoch':Number(user.sessionEpoch??0)}),
   this.db.putAction({...user,used:true,version:Number(user.version)+1},'active=:yes AND version=:v',{':yes':true,':v':user.version}),
   this.db.putAction({...invite,state:'redeemed',version:invite.version+1},'version=:v AND expiresAt>:now',{':v':invite.version,':now':this.now()}),
   {Delete:{TableName:this.db.table,Key:{pk:pendingPk,sk:'META'},ConditionExpression:'#id=:id AND expiresAt>:now',ExpressionAttributeNames:{'#id':'id'},ExpressionAttributeValues:{':id':invite.id,':now':this.now()}}},
   existing?this.db.check(poolKey(pool),'MEMBER#'+recipient,'version=:v',{':v':existing.version}):this.db.putAction({pk:poolKey(pool),sk:'MEMBER#'+recipient,actor:recipient,role:invite.role,version:1},'attribute_not_exists(pk)'),
   this.db.putAction({pk:userKey(recipient),sk:poolKey(pool),poolId:pool})
  ];
  try{await this.db.transact(actions);}catch(e){if(conditionalFailure(e))throw unavailable();throw e;}
  return pool;
 }
 async send(actor:string,pool:string,invite:PoolInviteResult,url:string):Promise<DeliveryStatus>{
  if(!this.mail)return {email:invite.email,status:'not configured'};
  // Delivery provider gets the actual URL; raw verifier is never persisted in the outbox.
  return this.mail(actor,pool,invite,{email:invite.email,title:'Pensieve pool invitation',url,expiresAt:invite.expiresAt,verified:true,kind:'pool-invitation'});
 }
}
