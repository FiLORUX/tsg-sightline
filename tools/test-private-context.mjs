import assert from 'node:assert/strict';
import { accessIdentity, privateContext } from '../worker/private-context.mjs';
const issuer='https://test-team.cloudflareaccess.com',aud='synthetic-access-app',email='engineer@example.invalid',now=1700000000000;
const keys=await crypto.subtle.generateKey({name:'RSASSA-PKCS1-v1_5',modulusLength:2048,publicExponent:new Uint8Array([1,0,1]),hash:'SHA-256'},true,['sign','verify']);
const jwk=await crypto.subtle.exportKey('jwk',keys.publicKey);jwk.kid='test-key';jwk.alg='RS256';
// The Workers runtime rejects redirect:'error' without the fetch_redirect_error
// compatibility flag, so a certificate fetch using it throws in production while
// Node accepts it; pin the mode to one the deployed runtime supports.
const fetcher=async(url,init={})=>{assert.equal(url,issuer+'/cdn-cgi/access/certs');assert.ok(['follow','manual'].includes(init.redirect),'certs fetch must use a redirect mode the Workers runtime accepts');return Response.json({keys:[jwk]})};
const b64=x=>Buffer.from(x).toString('base64url');
async function jwt(claims={},header={}){
 const data=b64(JSON.stringify({alg:'RS256',kid:'test-key',...header}))+'.'+b64(JSON.stringify({iss:issuer,aud:[aud],exp:now/1000+300,email,...claims}));
 return data+'.'+b64(await crypto.subtle.sign('RSASSA-PKCS1-v1_5',keys.privateKey,new TextEncoder().encode(data)));
}
const token=await jwt(),ctx={fetcher,clock:()=>now},path='https://example.invalid/context/'+'a'.repeat(64)+'.json';
const req=(t=token,method='GET')=>new Request(path,{method,headers:t?{'CF-Access-Jwt-Assertion':t,'X-Thast-Proxy':'tsg'}:{'X-Thast-Proxy':'tsg'}});
let gets=0;const obj=(readers=[email])=>({size:2,customMetadata:{readers:JSON.stringify(readers)},body:new Response('{}').body});
const env={SIGHTLINE_ACCESS_ISSUER:issuer,SIGHTLINE_ACCESS_AUD:aud,SIGHTLINE_CONTEXTS:{async get(key){assert.equal(key,'context/'+'a'.repeat(64)+'.json');gets++;return obj()}}};
assert.equal(await accessIdentity(token,issuer,aud,fetcher,()=>now),email);
assert.equal(await accessIdentity(await jwt({aud:['other']}),issuer,aud,fetcher,()=>now),null);
assert.equal(await accessIdentity(await jwt({exp:now/1000-1}),issuer,aud,fetcher,()=>now),null);
assert.equal(await accessIdentity(await jwt({iss:'https://other.cloudflareaccess.com'}),issuer,aud,fetcher,()=>now),null);
const tampered=token.split('.');tampered[1]=b64(JSON.stringify({iss:issuer,aud:[aud],exp:now/1000+300,email:'intruder@example.invalid'}));
assert.equal(await accessIdentity(tampered.join('.'),issuer,aud,fetcher,()=>now),null);
assert.equal((await privateContext(req(),{},ctx)).status,404);
assert.equal((await privateContext(req(null),env,ctx)).status,401);assert.equal(gets,0);
assert.equal((await privateContext(req('forged'),env,ctx)).status,401);assert.equal(gets,0);
assert.equal((await privateContext(req(),{...env,SIGHTLINE_CONTEXTS:{async get(){return obj(['someone@example.invalid'])}}},ctx)).status,403);
const res=await privateContext(req(),env,ctx);assert.equal(res.status,200);assert.equal(res.headers.get('cache-control'),'private, no-store');assert.equal(await res.text(),'{}');
assert.equal((await privateContext(req(token,'POST'),env,ctx)).status,405);
const authReq=new Request(path+'?view=authorise',{headers:{'CF-Access-Jwt-Assertion':token}});
const auth=await privateContext(authReq,env,ctx);
assert.equal(auth.status,200);assert.match(auth.headers.get('content-type'),/^text\/html/);
assert.equal(auth.headers.get('cache-control'),'private, no-store');assert.match(await auth.text(),/Venue access confirmed/);
const anon=await privateContext(new Request(path+'?view=authorise'),env,ctx);assert.equal(anon.status,401);
assert.equal((await privateContext(authReq,{...env,SIGHTLINE_CONTEXTS:{async get(){return obj(['other@example.invalid'])}}},ctx)).status,403);
console.log('Private context: signature, expiry, audience, issuer, ACL, disabled binding and no-store tests passed');

import {applyLiveEdit} from '../worker/private-context.mjs';
const id='b'.repeat(32),name='c'.repeat(64)+'.png',pubKey='projects/'+id+'/latest.json',accessKey='projects/'+id+'/access.json';
const pub={format:'sightline-live/1',projectId:id,sequence:7,publishedAt:new Date(now).toISOString(),project:{format:'camera-plan/6',meta:{production:'Synthetic',venue:'Synthetic',revision:'R04'},content:{width:100,height:100},pxPerMetre:10,cameras:[],dimensions:[],nextNumber:1,sheet:{paper:'A3',ratio:'fit'}},assets:{background:{name,bytes:3,width:100,height:100}}};
const data=new Map();let writes=0,events=0;
function store(k,value,metadata={},etag='etag-'+(++writes)){const bytes=typeof value==='string'?value:JSON.stringify(value);data.set(k,{bytes,customMetadata:metadata,etag})}
store(pubKey,pub,{assets:JSON.stringify([name])},'initial');
store(accessKey,{}, {readers:JSON.stringify([email]),editors:JSON.stringify([email])});
store('context/'+'a'.repeat(64)+'.json',{}, {projectId:id});
store('projects/'+id+'/assets/'+name,'abc');
const toObject=o=>({size:Buffer.byteLength(o.bytes),etag:o.etag,httpEtag:'"'+o.etag+'"',customMetadata:o.customMetadata,body:new Response(o.bytes).body});
const bucket={async get(k){return data.has(k)?toObject(data.get(k)):null},async head(k){return data.has(k)?{customMetadata:data.get(k).customMetadata}:null},async put(k,value,options){if(data.get(k)?.etag!==options.onlyIf.etagMatches)return null;store(k,value,options.customMetadata);return toObject(data.get(k))}};
const liveEnv={...env,SIGHTLINE_CONTEXTS:bucket,SIGHTLINE_EVENTS:{idFromName:x=>x,get:()=>({async fetch(url){assert.match(url,/changed$/);events++;return new Response(null,{status:204})}})}};
const livePath='https://example.invalid/context/project/'+id+'.json',assetPath='https://example.invalid/context/project/'+id+'/asset/'+name;
const request=(url,opts={})=>new Request(url,{...opts,headers:{Origin:'https://tsg.thast.live','CF-Access-Jwt-Assertion':token,...opts.headers}});
const edit={cameras:[{id:'one',mount:'tripodHeavy',x:4,y:5,heading:0,path:[]}],dimensions:[],nextNumber:2,sheet:{paper:'A3',ratio:'fit'}};
const put=(etag,body=edit)=>request(livePath,{method:'PUT',headers:{'Content-Type':'application/json','If-Match':etag},body:JSON.stringify(body)});
const get=()=>privateContext(request(livePath),liveEnv,ctx);
let lr=await privateContext(request(path),liveEnv,ctx);
assert.equal(lr.status,200);assert.equal(lr.headers.get('X-Sightline-Role'),'editor');assert.equal((await lr.json()).sequence,7);
assert.equal((await privateContext(request(livePath,{headers:{'If-None-Match':'"initial"'}}),liveEnv,ctx)).status,304);
assert.equal((await privateContext(request(assetPath),liveEnv,ctx)).status,200);
assert.equal((await privateContext(new Request(assetPath),liveEnv,ctx)).status,401);
const responses=await Promise.all([privateContext(put('"initial"'),liveEnv,ctx),privateContext(put('"initial"'),liveEnv,ctx)]);
assert.deepEqual(responses.map(r=>r.status).sort(),[200,412]);assert.equal(events,1);
lr=await get();const newTag=lr.headers.get('ETag'),saved=await lr.json();assert.equal(saved.sequence,8);assert.equal(saved.project.cameras[0].x,4);assert.deepEqual(saved.assets,pub.assets);
assert.equal((await privateContext(put(newTag,{...edit,assets:{}}),liveEnv,ctx)).status,400);
assert.equal((await privateContext(put(newTag,{...edit,cameras:[...edit.cameras,...edit.cameras]}),liveEnv,ctx)).status,400);
assert.throws(()=>applyLiveEdit(pub,{...edit,cameras:[{...edit.cameras[0],x:Infinity}]},now));
store(accessKey,{}, {readers:JSON.stringify([email]),editors:'[]'});
assert.equal((await privateContext(put(newTag),liveEnv,ctx)).status,403);
lr=await get();assert.equal(lr.headers.get('X-Sightline-Role'),'viewer');
store(accessKey,{}, {readers:'[]',editors:'[]'});
assert.equal((await privateContext(request(livePath,{headers:{'If-None-Match':newTag}}),liveEnv,ctx)).status,403);
assert.equal((await privateContext(request(assetPath),liveEnv,ctx)).status,403);
store(accessKey,{}, {readers:JSON.stringify([email]),editors:'[]'});
store(pubKey,{...saved,sequence:9,assets:{}},{assets:'[]'});
assert.equal((await privateContext(request(assetPath),liveEnv,ctx)).status,404);
data.delete(pubKey);
assert.equal((await privateContext(request(path),liveEnv,ctx)).status,503);
console.log('Live alias, conditional save race, read-only/revoked ACL, immutable asset and no stale fallback tests passed.');

import {ProjectEvents} from '../worker/project-events.mjs';
let notifications=0,closed=0;
const sockets=[{deserializeAttachment:()=>({expires:Date.now()+5000}),send(msg){assert.equal(msg,'changed');notifications++}},{deserializeAttachment:()=>({expires:0}),close(){closed++}}];
const eventObject=new ProjectEvents({getWebSockets:()=>sockets},{});
assert.equal((await eventObject.fetch(new Request('https://events.internal/changed',{method:'POST'}))).status,204);
assert.equal(notifications,1);assert.equal(closed,1);
assert.equal((await eventObject.fetch(new Request('https://events.internal/changed'))).status,404);
console.log('ProjectEvents invalidation and socket expiry checks passed.');
