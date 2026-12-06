import assert from 'node:assert/strict';
import {publicContext,publicProject,publicRecord,publicEdit,legacyOwner,prepareLegacyPublication} from '../worker/public-projects.mjs';
import {applyLiveEdit} from '../worker/private-context.mjs';
const owner='david@thast.se',issuer='https://test-team.cloudflareaccess.com',aud='test',now=1700000000000;
const keys=await crypto.subtle.generateKey({name:'RSASSA-PKCS1-v1_5',modulusLength:2048,publicExponent:new Uint8Array([1,0,1]),hash:'SHA-256'},true,['sign','verify']);
const jwk=await crypto.subtle.exportKey('jwk',keys.publicKey);jwk.kid='test';jwk.alg='RS256';
const b64=x=>Buffer.from(x).toString('base64url');
async function jwt(email){const text=b64(JSON.stringify({alg:'RS256',kid:'test'}))+'.'+b64(JSON.stringify({iss:issuer,aud:[aud],email,exp:now/1000+300}));return text+'.'+b64(await crypto.subtle.sign('RSASSA-PKCS1-v1_5',keys.privateKey,new TextEncoder().encode(text)))}
const ownerToken=await jwt(owner),otherToken=await jwt('other@example.invalid');
let verify=true,rate=true,notifications=0;
const fetcher=async(url)=>url.includes('/certs')?Response.json({keys:[jwk]}):Response.json({success:verify,hostname:'tsg.thast.live',action:'publish-project'});
const opts={fetcher,clock:()=>now};
const data=new Map();let serial=0;
function store(k,bytes,meta={},etag='v'+(++serial)){data.set(k,{bytes:Buffer.from(bytes),meta,etag})}
const obj=o=>({size:o.bytes.length,body:new Response(o.bytes).body,etag:o.etag,httpEtag:'"'+o.etag+'"',customMetadata:o.meta});
const bucket={async get(k){return data.has(k)?obj(data.get(k)):null},async head(k){return data.has(k)?obj(data.get(k)):null},async put(k,bytes,opts){const old=data.get(k);if(opts.onlyIf?.etagDoesNotMatch==='*'&&old||opts.onlyIf?.etagMatches&&old?.etag!==opts.onlyIf.etagMatches)return null;store(k,bytes,opts.customMetadata);return obj(data.get(k))}};
const env={SIGHTLINE_CONTEXTS:bucket,SIGHTLINE_ACCESS_ISSUER:issuer,SIGHTLINE_ACCESS_AUD:aud,SIGHTLINE_TURNSTILE_SITEKEY:'site',SIGHTLINE_TURNSTILE_SECRET:'secret',SIGHTLINE_CREATE_LIMIT:{async limit(){return {success:rate}}},SIGHTLINE_EVENTS:{idFromName:id=>id,get:()=>({async fetch(){notifications++;return new Response(null,{status:204})}})}};
const id='1'.repeat(32),alias='2'.repeat(64),img='3'.repeat(64)+'.png',base='https://example.invalid',view='/view/project/'+id+'.json',admin='/context/admin/project/'+id+'.json';
const p={format:'camera-plan/6',meta:{production:'Synthetic',revision:'R04',privateField:'SECRET'},content:{width:100,height:100},pxPerMetre:20,calibrated:true,scaleEvidence:{status:'estimated',source:'PRIVATE SOURCE',pxPerMetre:20},sheet:{paper:'A3',ratio:'fit'},cameras:[{id:'c1',number:'1',mount:'tripodHeavy',x:12,y:13,heading:0,path:[],chainDetails:{notes:'PRIVATE NOTES'},grip:{reference:'PRIVATE SUPPLIER'},extra:{dwg:'SECRET'}}],dimensions:[],nextNumber:2,vector:{raw:'DWG'},background:{href:'PRIVATE'},logo:{href:'SECRET'}};
const suspended={...p.cameras[0],mount:'easyrig',grip:{system:'easyrig-cinema3'},path:[{x:12,y:13},{x:22,y:24}]};
const publishedRig=publicProject({...p,cameras:[suspended]}).cameras[0];
assert.equal(publishedRig.mount,suspended.mount);
assert.deepEqual(publishedRig.grip,suspended.grip);
assert.deepEqual(publishedRig.path,suspended.path);
// The base drawing's crop reaches the public view; its reference (free
// text) and anything else nested under the underlay do not, and a project
// without one gains none.
const cropped=publicProject({...p,underlay:{reference:'ORIGINATOR · DWG NO. · DATE',crop:{x:4,y:5,width:60,height:40,extra:1},attachment:'PRIVATE'}});
assert.deepEqual(cropped.underlay,{crop:{x:4,y:5,width:60,height:40}});
assert(!JSON.stringify(cropped).includes('ORIGINATOR'),'the base drawing reference is not published');
assert.equal('underlay' in publicProject({...p,underlay:{reference:'ORIGINATOR'}}),false,'a reference alone publishes no underlay');
assert.equal('underlay' in publicProject(p),false);
assert.equal(publicProject({...p,underlay:{crop:{x:0.5,y:0,width:60,height:40}}}).underlay,undefined,'a fractional crop is not published');
const rec={format:'sightline-live/1',publication:'public-view/1',projectId:id,sequence:1,publishedAt:new Date(now).toISOString(),project:p,assets:{background:{name:img,width:100,height:100,bytes:3}}};
const safe=publicRecord(rec,id);assert(!JSON.stringify(safe).includes('PRIVATE'));assert(!JSON.stringify(safe).includes('SECRET'));assert.equal(safe.project.vector,null);
// Geometry coverage is an allowlisted public assertion, never a channel for
// private source notes or an implicit claim that an older asset is complete.
const geometryName='4'.repeat(64)+'.glb';
const geometryRecord=scope=>publicRecord({...rec,assets:{...rec.assets,geometry:{name:geometryName,bytes:123,scope,notes:'PRIVATE SOURCE'}}},id);
assert.deepEqual(geometryRecord('partial').assets.geometry,{name:geometryName,bytes:123,scope:'partial',limitations:{status:'unknown',items:[]}});
assert.equal(geometryRecord('complete').assets.geometry.scope,'complete');
assert.equal(geometryRecord(undefined).assets.geometry.scope,'unknown');
assert.equal(geometryRecord('PRIVATE SOURCE').assets.geometry.scope,'unknown');
assert(!JSON.stringify(geometryRecord('partial')).includes('PRIVATE SOURCE'));
const withLimitations=limitations=>publicRecord({...rec,assets:{...rec.assets,geometry:{name:geometryName,bytes:123,scope:'partial',limitations}}},id).assets.geometry.limitations;
assert.deepEqual(withLimitations({status:'declared',items:['approximated-seating','omitted-rigging','omitted-pa']}),{status:'declared',items:['approximated-seating','omitted-rigging','omitted-pa']});
assert.deepEqual(withLimitations({status:'declared',items:['omitted-roof','PRIVATE SOURCE'],notes:'PRIVATE'}),{status:'unknown',items:['omitted-roof']});
assert.deepEqual(withLimitations({status:'declared',items:[]}),{status:'unknown',items:[]});
assert.deepEqual(withLimitations({status:'declared',items:['omitted-roof','omitted-roof']}),{status:'unknown',items:['omitted-roof']});
assert.deepEqual(withLimitations('PRIVATE'),{status:'unknown',items:[]});
assert(!JSON.stringify(withLimitations({status:'declared',items:['PRIVATE SOURCE'],source:'PRIVATE'})).includes('PRIVATE'));
const projected=(scope,limitations)=>publicRecord({...rec,assets:{...rec.assets,geometry:{name:geometryName,bytes:123,scope,limitations}}},id).assets.geometry;
assert.equal(projected('complete',{status:'declared',items:['omitted-roof']}).scope,'partial');
assert.equal(projected('complete',{status:'declared',items:['preliminary-alignment','unverified-vertical-datum']}).scope,'partial');
assert.deepEqual(withLimitations({status:'declared',items:['preliminary-alignment','unverified-vertical-datum']}),{status:'declared',items:['preliminary-alignment','unverified-vertical-datum']});
assert.equal(projected('complete',{status:'declared',items:['PRIVATE SOURCE']}).scope,'unknown');
assert.equal(projected('complete',{status:'declared',items:['omitted-roof','PRIVATE SOURCE']}).scope,'partial');
assert.equal(projected('complete',undefined).scope,'complete');
store('projects/'+id+'/latest.json',JSON.stringify(rec),{visibility:'public',assets:JSON.stringify([img])},'initial');
store('context/'+alias+'.json','{}',{projectId:id});store('projects/'+id+'/assets/'+img,'abc',{publicDerivative:'1'});
const request=(path,method='GET',token='',body,headers={})=>new Request(base+path,{method,headers:{Origin:'https://tsg.thast.live',...(token?{'CF-Access-Jwt-Assertion':token}:{}),...(body?{'Content-Type':'application/json'}:{}),...headers},...(body?{body:JSON.stringify(body)}:{})});
const run=(...a)=>publicContext(request(...a),env,opts);
let r=await run(view);assert.equal(r.status,200);assert.equal(r.headers.get('X-Sightline-Role'),'viewer');assert.equal(r.headers.get('X-Sightline-Version'),'"initial"');assert(!JSON.stringify(await r.json()).includes('PRIVATE'));
assert.equal((await run('/view/alias/'+alias+'.json')).status,200);assert.equal((await run('/view/project')).status,404);
assert.equal((await run('/view/project/'+id+'/asset/'+img)).status,200);assert.equal((await run('/view/project/'+id+'/asset/file.dwg')).status,404);
store('projects/'+id+'/assets/'+img,'abc',{});assert.equal((await run('/view/project/'+id+'/asset/'+img)).status,404);
assert.equal((await run('/context/admin/session','GET',otherToken)).status,403);assert.equal((await run('/context/admin/session','GET',ownerToken)).status,200);
assert.equal(await legacyOwner(request(view,'GET',otherToken),env,opts),false);
const edit={cameras:p.cameras,dimensions:[],nextNumber:2,sheet:p.sheet};
assert.equal((await run(view,'PUT',ownerToken,edit,{'If-Match':'"initial"'})).status,405);
assert.equal((await run(admin,'PUT','',edit,{'If-Match':'"initial"'})).status,401);
assert.equal((await run(admin,'PUT',otherToken,edit,{'If-Match':'"initial"'})).status,403);
const results=await Promise.all([run(admin,'PUT',ownerToken,edit,{'If-Match':'"initial"'}),run(admin,'PUT',ownerToken,edit,{'If-Match':'"initial"'})]);assert.deepEqual(results.map(r=>r.status).sort(),[200,412]);assert.equal(notifications,1);const saved=results.find(r=>r.status===200);assert.equal(saved.headers.get('X-Sightline-Version'),saved.headers.get('ETag'));const version=saved.headers.get('X-Sightline-Version');const unchanged=await run(view,'GET','',undefined,{'If-None-Match':version});assert.equal(unchanged.status,304);assert.equal(unchanged.headers.get('X-Sightline-Version'),version);
assert.equal((await run(view)).status,200);
{
  // Save to project carries the title block and the underlay. The public
  // fields are published; the owner's own fields are stored beside the
  // publication and returned only to the owner. An unchanged project stores
  // the same bytes as before, and an older client's edit keeps them all.
  const tid='5'.repeat(32),tview='/view/project/'+tid+'.json',tadmin='/context/admin/project/'+tid+'.json',tkey='projects/'+tid+'/latest.json';
  const title={production:'Synthetic hall',venue:'Synthetic venue',date:'2026-01-31',revision:'T1',author:'A. Author'};
  const seeded=JSON.stringify(publicRecord({...rec,projectId:tid,project:{...p,meta:title,underlay:{crop:{x:4,y:5,width:60,height:40}}}},tid));
  const reset=()=>store(tkey,seeded,{visibility:'public',assets:JSON.stringify([img])},'title-0');
  const put=async(body,token=ownerToken)=>{const r=await run(tadmin,'PUT',token,body,{'If-Match':'"'+data.get(tkey).etag+'"'});return r.status};
  const bytes=()=>data.get(tkey).bytes.toString('utf8'),stored=()=>JSON.parse(bytes());
  const plot={cameras:p.cameras,dimensions:[],nextNumber:2,sheet:{paper:'A2',ratio:'200'}};
  reset();assert.equal(await put(plot),200);const plotOnly=bytes();
  assert.equal(plotOnly,JSON.stringify(publicRecord(applyLiveEdit(JSON.parse(seeded),publicEdit(plot),now),tid)),'an edit without title fields stores what it always stored');
  reset();assert.equal(await put({...plot,meta:{...title,client:'',notes:'',drawingNumber:''},underlay:{crop:{x:4,y:5,width:60,height:40}}}),200);
  assert.equal(bytes(),plotOnly,'unchanged title fields store byte-identical data');
  // Every field the owner edits.
  const owner={client:'CLIENT A',notes:'First note\r\nSecond note',drawingNumber:'DWG-0042'};
  const edited={production:'Edited hall',venue:'Edited venue',date:'2026-02-14',revision:'T2 · Positions moved for the second half',author:'B. Author'};
  reset();assert.equal(await put({...plot,meta:{...edited,...owner},underlay:{crop:{x:4,y:5,width:50,height:40},reference:'ORIGINATOR · DWG NO. · DATE'}}),200);
  assert.deepEqual(stored().project.meta,edited,'the public title fields are published, a long revision whole');
  assert.deepEqual(stored().project.underlay,{crop:{x:4,y:5,width:50,height:40}});
  assert.deepEqual(stored().ownerFields,{...owner,reference:'ORIGINATOR · DWG NO. · DATE'});
  const pub=await run(tview);const pubText=await pub.text();
  for(const secret of ['CLIENT A','First note','DWG-0042','ORIGINATOR','ownerFields'])assert(!pubText.includes(secret),'not public: '+secret);
  assert.deepEqual(JSON.parse(pubText).project.meta,edited);
  assert.equal((await run(tadmin)).status,401);assert.equal((await run(tadmin,'GET',otherToken)).status,403);
  const mine=await run(tadmin,'GET',ownerToken);assert.equal(mine.status,200);assert.equal(mine.headers.get('X-Sightline-Role'),'editor');
  assert.equal(mine.headers.get('X-Sightline-Version'),pub.headers.get('X-Sightline-Version'),'the owner reads the same version as the public');
  const mineJson=await mine.json();
  assert.deepEqual(mineJson.project.meta,{...edited,...owner});
  assert.deepEqual(mineJson.project.underlay,{crop:{x:4,y:5,width:50,height:40},reference:'ORIGINATOR · DWG NO. · DATE'});
  assert.equal('ownerFields' in mineJson,false);
  assert.equal((await run(tadmin,'GET',ownerToken,undefined,{'If-None-Match':mine.headers.get('X-Sightline-Version')})).status,304);
  // An older client sends the plot alone: nothing else changes.
  const before=stored();assert.equal(await put(plot),200);
  assert.deepEqual(stored().project.meta,before.project.meta);assert.deepEqual(stored().project.underlay,before.project.underlay);assert.deepEqual(stored().ownerFields,before.ownerFields);
  // Emptied owner fields and crop leave no trace behind.
  assert.equal(await put({...plot,meta:{...edited,client:'',notes:'',drawingNumber:''},underlay:{}}),200);
  assert.equal('ownerFields' in stored(),false);assert.equal('underlay' in stored().project,false);
  // Strict validation: refused whole, never cut short.
  const refused=[
    {...plot,meta:{...edited,client:'x'.repeat(257)}},{...plot,meta:{...edited,notes:'x'.repeat(4097)}},
    {...plot,meta:{...edited,revision:'x'.repeat(257)}},{...plot,meta:{...edited,date:'x'.repeat(33)}},
    {...plot,meta:{...edited,privateField:'SECRET'}},{...plot,meta:{production:'Only'}},{...plot,meta:{...edited,author:7}},
    {...plot,meta:'Edited'},{...plot,meta:{...edited,reference:'In the wrong place'}},
    {...plot,underlay:{crop:{x:0.5,y:0,width:60,height:40}}},{...plot,underlay:{crop:{x:0,y:0,width:60,height:40,extra:1}}},
    {...plot,underlay:{crop:{x:0,y:0,width:0,height:40}}},{...plot,underlay:{reference:'x'.repeat(257)}},{...plot,underlay:{attachment:'PRIVATE'}},
    {...plot,ownerFields:{client:'CLIENT A'}}
  ];
  for(const body of refused){const tag=data.get(tkey).etag;assert.equal(await put(body),400,JSON.stringify(body).slice(-80));assert.equal(data.get(tkey).etag,tag)}
  assert.equal(await put({...plot,meta:{...edited,...owner}},otherToken),403);
}
const create={project:p,consent:true,token:'verified'};
rate=false;assert.equal((await run('/view/create','POST','',create)).status,429);rate=true;
verify=false;assert.equal((await run('/view/create','POST','',create)).status,403);verify=true;
assert.equal((await run('/view/create','POST','',{...create,consent:false})).status,400);
r=await run('/view/create','POST','',{...create,projectId:id});assert.equal(r.status,201);const first=await r.json();assert.match(first.projectId,/^[a-f0-9]{32}$/);assert.notEqual(first.projectId,id);
const second=await (await run('/view/create','POST','',create)).json();assert.notEqual(first.projectId,second.projectId);
const published=await (await run('/view/project/'+first.projectId+'.json')).json();assert.equal(published.viewKind,'position-study');assert.equal(published.sequence,1);
assert.equal((await publicContext(request('/view/create','POST','',create),{...env,SIGHTLINE_TURNSTILE_SECRET:null},opts)).status,503);
store('projects/'+id+'/latest.json',JSON.stringify(rec),{visibility:'restricted'});assert.equal((await run(view)).status,404);assert.equal((await run('/view/alias/'+alias+'.json')).status,409);
console.log('Public derivatives, opaque creation, owner-only CAS saves, rejected anonymous writes and no stale alias fallback passed.');

const migrationDigest='9'.repeat(64),migrationPath='/view/alias/'+migrationDigest+'.json',sourceKey='context/'+migrationDigest+'.json';
const png='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
const legacy={format:'sightline-context/2',project:{...p,content:{width:1,height:1},background:{href:png,width:1,height:1}}};
store(sourceKey,JSON.stringify(legacy),{readers:'["private@example.invalid"]'},'approved-source');
const before=data.get(sourceKey).bytes.toString();
assert.equal((await run(migrationPath)).status,409);
const fingerprint=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',data.get(sourceKey).bytes)),v=>v.toString(16).padStart(2,'0')).join('');
const approved={...env,SIGHTLINE_PUBLIC_LEGACY_APPROVAL:migrationDigest+':'+fingerprint};
assert.equal((await publicContext(request(migrationPath),{...approved,SIGHTLINE_PUBLIC_LEGACY_APPROVAL:migrationDigest+':'+('0'.repeat(64))},opts)).status,409);
const migrated=await Promise.all([publicContext(request(migrationPath),approved,opts),publicContext(request(migrationPath),approved,opts)]);
assert(migrated.every(x=>x.status===200));const manifests=await Promise.all(migrated.map(x=>x.json()));
const migratedId=manifests[0].projectId;
assert.equal(manifests[1].projectId,migratedId);
assert.equal(data.get(sourceKey).bytes.toString(),before,'Private legacy source is retained');
assert(!JSON.stringify(manifests[0]).includes('PRIVATE'));
assert.equal(manifests[0].project.background,null);
assert.equal(manifests[0].project.vector,null);
const image=await run('/view/project/'+migratedId+'/asset/'+manifests[0].assets.background.name);assert.equal(image.status,200);
const reused=await (await run(migrationPath)).json();assert.equal(reused.projectId,migratedId);
const mk='projects/'+migratedId+'/latest.json';data.delete(mk);
assert.equal((await publicContext(request(migrationPath),approved,opts)).status,409,'Unpublished projects never fall back to stale private sources');
assert(!data.has(mk));
console.log('Explicit SHA-256-pinned migration, concurrent alias resolution, retained private source and no stale resurrection passed.');
