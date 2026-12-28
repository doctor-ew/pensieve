import type {IncomingMessage,ServerResponse} from 'node:http';
import type {HostedSessions} from './hosted-sessions.js';
import {PoolInviteError,type PoolInvitationService} from './pool-invitations.js';
const cookieValue=(req:IncomingMessage,name:string)=>new RegExp('(?:^|;\\s*)'+name+'=([a-f0-9]{64})(?:;|$)').exec(req.headers.cookie??'')?.[1]??'';
export function createPoolInviteRoutes(service:PoolInvitationService,sessions:HostedSessions,publicUrl:URL,body:(req:IncomingMessage)=>Promise<Record<string,unknown>>){
 const cookie=(value:string,age:number)=>'pensieve_pool_invite='+value+'; Path=/; HttpOnly; SameSite=Lax; Max-Age='+age+(publicUrl.protocol==='https:'?'; Secure':'');
 return async(req:IncomingMessage,res:ServerResponse,url:URL):Promise<boolean>=>{
  const path=url.pathname,entry='/api/team/pool-invitations/',owner=/^\/api\/team\/pools\/([^/]+)\/invitations(?:\/([^/]+)\/revoke)?$/.exec(path);
  if(!path.startsWith(entry)&&!owner)return false;
  const reply=(code:number,value:unknown)=>{res.writeHead(code,{'Content-Type':'application/json'});res.end(JSON.stringify(value));};
  try{
   const binding=cookieValue(req,'pensieve_pool_invite');
   if(req.method==='GET'&&path===entry+'pending'){reply(200,{pending:await service.pending(binding)});return true;}
   if(req.method!=='GET'&&req.headers.origin!==publicUrl.origin)throw new PoolInviteError(403,'Same-origin invitation required.');
   if(req.method==='POST'&&path===entry+'start'){const input=await body(req);const next=await service.start(input.token);res.setHeader('Set-Cookie',cookie(next,3600));reply(200,{pending:true});return true;}
   if(req.method==='POST'&&path===entry+'cancel'){res.setHeader('Set-Cookie',cookie('',0));reply(200,{ok:true});return true;}
   const sessionToken=cookieValue(req,'pensieve_session'),session=sessionToken?await sessions.get(sessionToken):undefined;
   if(!session)throw new PoolInviteError(401,'Sign in first.');
   if(req.method==='POST'&&path===entry+'accept'){const poolId=await service.accept(binding,sessionToken,session);res.setHeader('Set-Cookie',cookie('',0));reply(200,{poolId});return true;}
   if(owner){
    const [,pool,id]=owner;
    if(req.method==='GET'&&!id){reply(200,{invitations:await service.list(session.userId,pool)});return true;}
    if(req.method==='POST'&&id){await service.revoke(session.userId,pool,id);reply(200,{ok:true});return true;}
    if(req.method==='POST'){
     const input=await body(req),invite=await service.create(session.userId,pool,input.email,input.role),link=new URL('/',publicUrl).href+'#pool-invite='+invite.token;
     const {token,...summary}=invite;
     let delivery;if(input.send===true&&service.send){try{delivery=await service.send(session.userId,pool,invite,link);}catch{delivery={email:invite.email,status:'not confirmed; copy link instead'};}}
     reply(201,{...summary,url:link,delivery});return true;
    }
   }
   reply(404,{error:'Invitation route unavailable.'});
  }catch(e){reply(e instanceof PoolInviteError?e.status:400,{error:e instanceof PoolInviteError?e.message:'Invitation could not be processed.'});}
  return true;
 };
}
