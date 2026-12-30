/* Copyright (c) 2026 Moggcord contributors. SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';
const test=require('node:test'), assert=require('node:assert/strict'), http=require('node:http'), {DatabaseSync}=require('node:sqlite'), {randomUUID,randomBytes,createHash}=require('node:crypto');
const {createClientTags}=require('../../server/client-tags/client-tags.cjs');
test('Authenticated pairing, live invitations, membership removal, ban and unban are enforced on the server',async t=>{
  const db=new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys=ON; CREATE TABLE users(id TEXT PRIMARY KEY,username TEXT NOT NULL)');
  const owner={id:randomUUID(),username:'owner'}, friend={id:randomUUID(),username:'friend'}, other={id:randomUUID(),username:'other'};
  for(const user of [owner,friend,other]) db.prepare('INSERT INTO users VALUES(?,?)').run(user.id,user.username);
  const blocked=new Set();
  const json=(res,status,value)=>{res.writeHead(status,{'Content-Type':'application/json'});res.end(JSON.stringify(value));};
  const readJson=async(req,max=65536)=>{const chunks=[];let size=0;for await(const chunk of req){size+=chunk.length;if(size>max)throw Object.assign(Error(),{status:413});chunks.push(chunk);}return JSON.parse(Buffer.concat(chunks).toString('utf8'));};
  const api=createClientTags({db,json,readJson,blocked:id=>blocked.has(id),rateLimit:()=>{},requireUser:req=>{
    const user=[owner,friend,other].find(user=>user.id===req.headers['x-test-user']);if(!user)throw Object.assign(Error(),{status:401});return user;
  }});
  const server=http.createServer(async(req,res)=>{try{if(!await api.handle(req,res,new URL(req.url,'http://localhost'),'https://moggcord.cc'))json(res,404,{});}catch(error){json(res,error.status||500,{error:{code:error.code||error.message}});}});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(async()=>{await new Promise(resolve=>server.close(resolve));db.close();});
  const base=`http://127.0.0.1:${server.address().port}/api/plugins/clienttags/`;
  const call=async(endpoint,{token,user,body,origin}={})=>{
    const response=await fetch(base+endpoint,{method:body===undefined?'GET':'POST',headers:{'Content-Type':'application/json',...(token?{Authorization:`Bearer ${token}`} : {}),...(user?{'x-test-user':user.id,'x-moggcord-request':'1'}:{}),...(origin?{Origin:origin}:{})},body:body===undefined?undefined:JSON.stringify(body)});
    return {status:response.status,data:await response.json()};
  };
  const login=async user=>{
    const start=await call('device/start',{body:{}});assert.equal(start.status,200);
    assert.equal((await call('device/poll',{token:start.data.deviceCode})).data.pending,true);
    assert.equal((await call('device/approve',{user,origin:'https://moggcord.cc',body:{code:start.data.userCode}})).status,200);
    assert.equal((await call('device/approve',{user:other,origin:'https://moggcord.cc',body:{code:start.data.userCode}})).status,400);
    const poll=await call('device/poll',{token:start.data.deviceCode});assert.equal(poll.status,200);
    assert.equal((await call('device/poll',{token:start.data.deviceCode})).status,401);
    return poll.data.token;
  };
  const a=await login(owner), b=await login(friend), c=await login(other);
  assert.equal((await call('account')).status,401);
  const op={id:randomUUID(),userId:'123',label:'Bestie',color:'#abcdef',kind:'add'};
  assert.equal((await call('operations',{token:a,body:op})).status,200);
  assert.equal((await call('operations',{token:a,body:op})).status,200);
  assert.equal((await call('operations',{token:a,body:{...op,id:randomUUID(),label:'__proto__'}})).status,400);
  const invite=(await call('invite',{token:a,body:{}})).data.code;
  assert.equal((await call('join',{token:b,body:{code:invite,userId:owner.id}})).status,200);
  let account=(await call('account',{token:b})).data;
  assert.equal(account.user.id,friend.id);assert.equal(account.subscriptions[0].tags['123'].Bestie,'#abcdef');
  assert.equal((await call('members',{token:a})).data.members[0].username,'friend');
  assert.equal((await call('member',{token:c,body:{userId:friend.id,action:'ban',listId:account.subscriptions[0].id}})).status,404);
  assert.equal((await call('member',{token:a,body:{userId:friend.id,action:'remove'}})).status,200);
  assert.equal((await call('account',{token:b})).data.subscriptions.length,0);
  assert.equal((await call('join',{token:b,body:{code:invite}})).status,200);
  const replacement=(await call('invite',{token:a,body:{}})).data.code;
  assert.equal((await call('join',{token:c,body:{code:invite}})).status,404);
  assert.equal((await call('account',{token:b})).data.subscriptions.length,1);
  assert.equal((await call('member',{token:a,body:{userId:friend.id,action:'ban'}})).status,200);
  account=(await call('account',{token:b})).data;assert.equal(account.subscriptions.length,0);
  assert.equal((await call('join',{token:b,body:{code:replacement}})).status,403);
  const listId=(await call('account',{token:a})).data.own.id;
  await call('leave',{token:b,body:{listId}});
  assert.equal((await call('join',{token:b,body:{code:replacement}})).status,403);
  assert.equal((await call('member',{token:a,body:{userId:friend.id,action:'remove'}})).status,409);
  await call('member',{token:a,body:{userId:friend.id,action:'unban'}});
  assert.equal((await call('account',{token:b})).data.subscriptions.length,0);
  assert.equal((await call('join',{token:b,body:{code:replacement}})).status,200);
  await call('operations',{token:b,body:{...op,id:randomUUID(),label:'Friend tag'}});
  assert.equal((await call('account',{token:a})).data.own.tags['123']['Friend tag'],undefined);
  const preflight=await fetch(base+'join',{method:'OPTIONS',headers:{Origin:'https://discord.com','Access-Control-Request-Method':'POST'}});
  assert.equal(preflight.status,204);assert.equal(preflight.headers.get('access-control-allow-origin'),'https://discord.com');
  assert.equal((await call('join',{token:b,origin:'https://evil.example',body:{code:replacement}})).status,403);
  assert.equal((await call('device/approve',{user:owner,origin:'https://discord.com',body:{code:'123456789012'}})).status,403);
  blocked.add(friend.id);assert.equal((await call('account',{token:b})).status,401);blocked.delete(friend.id);
  await call('logout',{token:b,body:{}});assert.equal((await call('account',{token:b})).status,401);
  assert.notEqual(db.prepare('SELECT hash FROM client_tag_tokens LIMIT 1').get().hash,a);
  db.prepare('UPDATE client_tag_tokens SET expires_at=0 WHERE user_id=?').run(owner.id);
  assert.equal((await call('account',{token:a})).status,401);
});

async function editorFixture(t,{legacy=false,onRead=()=>{}}={}) {
  const db=new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys=ON; CREATE TABLE users(id TEXT PRIMARY KEY,username TEXT NOT NULL)');
  const users=Object.fromEntries(['owner','editor','viewer','outsider'].map(username=>[username,{id:randomUUID(),username}]));
  for(const user of Object.values(users)) db.prepare('INSERT INTO users VALUES(?,?)').run(user.id,user.username);
  if(legacy) {
    db.exec(`CREATE TABLE client_tag_lists(id TEXT PRIMARY KEY,owner_id TEXT NOT NULL UNIQUE REFERENCES users(id),name TEXT NOT NULL);
      CREATE TABLE client_tag_members(list_id TEXT NOT NULL REFERENCES client_tag_lists(id),user_id TEXT NOT NULL REFERENCES users(id),status TEXT NOT NULL CHECK(status IN ('active','removed','banned')),joined_at INTEGER NOT NULL,PRIMARY KEY(list_id,user_id));`);
    const listId=randomUUID();
    db.prepare('INSERT INTO client_tag_lists VALUES(?,?,?)').run(listId,users.owner.id,'Legacy list');
    db.prepare("INSERT INTO client_tag_members VALUES(?,?,'active',?)").run(listId,users.editor.id,Date.now());
  }
  const blocked=new Set();
  const json=(res,status,value)=>{res.writeHead(status,{'Content-Type':'application/json'});res.end(JSON.stringify(value));};
  const readJson=async(req,max=65536)=>{onRead(req);const chunks=[];let size=0;for await(const chunk of req){size+=chunk.length;if(size>max)throw Object.assign(Error(),{status:413});chunks.push(chunk);}return JSON.parse(Buffer.concat(chunks).toString('utf8'));};
  const api=createClientTags({db,json,readJson,blocked:id=>blocked.has(id),rateLimit:()=>{},requireUser:()=>{throw Object.assign(Error(),{status:401});}});
  const tokens=Object.fromEntries(Object.keys(users).map(name=>[name,randomBytes(32).toString('base64url')]));
  for(const [name,token] of Object.entries(tokens)) db.prepare('INSERT INTO client_tag_tokens VALUES(?,?,?)').run(createHash('sha256').update(token).digest('hex'),users[name].id,Date.now()+60000);
  const server=http.createServer(async(req,res)=>{try{if(!await api.handle(req,res,new URL(req.url,'http://localhost'),'https://moggcord.cc'))json(res,404,{});}catch(error){json(res,error.status||500,{error:{code:error.code||error.message}});}});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(async()=>{await new Promise(resolve=>server.close(resolve));db.close();});
  const base=`http://127.0.0.1:${server.address().port}/api/plugins/clienttags/`;
  const call=async(endpoint,name='owner',body)=>{
    const response=await fetch(base+endpoint,{method:body===undefined?'GET':'POST',headers:{'Content-Type':'application/json',Authorization:`Bearer ${tokens[name]}`},body:body===undefined?undefined:JSON.stringify(body)});
    return {status:response.status,data:await response.json()};
  };
  const own=(await call('account')).data.own;
  const invite=(await call('invite','owner',{})).data.code;
  return {db,users,tokens,call,blocked,base,listId:own.id,invite};
}

test('Existing memberships migrate to viewers without changing data and owner snapshots remain editable',async t=>{
  const fixture=await editorFixture(t,{legacy:true});
  const {db,call,listId}=fixture;
  const role=db.prepare('PRAGMA table_info(client_tag_members)').all().find(column=>column.name==='role');
  assert.equal(role.dflt_value,"'viewer'");
  assert.equal(db.prepare('SELECT role FROM client_tag_members').get().role,'viewer');
  assert.equal((await call('account')).data.own.canEdit,true);
  const subscription=(await call('account','editor')).data.subscriptions[0];
  assert.equal(subscription.id,listId);assert.equal(subscription.canEdit,false);
  assert.equal((await call('members')).data.members[0].role,'viewer');
  const op={id:randomUUID(),userId:'123',label:'Legacy owner',color:'#abcdef',kind:'add'};
  assert.equal((await call('operations','owner',op)).status,200);
  assert.equal((await call('account')).data.own.tags['123']['Legacy owner'],'#abcdef');
  assert.throws(()=>db.prepare("UPDATE client_tag_members SET role='admin'").run());
});

test('Only active editors can change a shared target and revocation survives replay, removal, ban and rejoin',async t=>{
  const {users,call,blocked,listId,invite}=await editorFixture(t);
  for(const name of ['editor','viewer']) assert.equal((await call('join',name,{code:invite})).status,200);
  const operation=(label,extra={})=>({id:randomUUID(),userId:'123',label,color:'#123456',kind:'add',...extra});
  const denied=await call('operations','editor',operation('Denied',{listId}));
  assert.equal(denied.status,403);assert.equal(denied.data.error.code,'client_tags_write_denied');
  assert.equal((await call('shared-operations','editor',operation('Denied alias',{listId}))).status,403);
  assert.equal((await call('shared-operations','owner',operation('Missing shared target'))).status,400);
  const nonexistent=await call('operations','outsider',operation('Missing',{listId:randomUUID()}));
  assert.equal(nonexistent.status,403);assert.equal(nonexistent.data.error.code,'client_tags_write_denied');
  assert.equal((await call('operations','editor',operation('Invalid',{listId:'invalid'}))).status,400);
  assert.equal((await call('member','editor',{userId:users.editor.id,action:'editor',listId})).status,404);
  assert.equal((await call('member','owner',{userId:users.editor.id,action:'editor'})).status,200);
  assert.equal((await call('members')).data.members.find(member=>member.id===users.editor.id).role,'editor');
  assert.equal((await call('account','editor')).data.subscriptions[0].canEdit,true);
  assert.equal((await call('account','viewer')).data.subscriptions[0].canEdit,false);
  const shared=operation('Shared',{listId});
  assert.equal((await call('operations','editor',shared)).status,200);
  assert.equal((await call('operations','editor',shared)).status,200);
  assert.equal((await call('account')).data.own.tags['123'].Shared,'#123456');
  assert.equal((await call('account','viewer')).data.subscriptions[0].tags['123'].Shared,'#123456');
  assert.equal((await call('account','editor')).data.own.tags['123'],undefined);
  const sharedEndpoint=operation('Shared endpoint',{userId:'456',listId});
  assert.equal((await call('shared-operations','editor',sharedEndpoint)).status,200);
  assert.equal((await call('account')).data.own.tags['456']['Shared endpoint'],'#123456');
  assert.equal((await call('operations','viewer',operation('Viewer',{listId}))).status,403);
  const viewerOwn=(await call('account','viewer')).data.own.id;
  assert.equal((await call('operations','editor',operation('Isolated',{listId:viewerOwn}))).status,403);
  assert.equal((await call('member','editor',{userId:users.viewer.id,action:'ban',listId})).status,404);
  const editorInvite=(await call('invite','editor',{listId})).data.code;
  assert.notEqual(editorInvite,invite);
  assert.equal((await call('join','outsider',{code:editorInvite})).status,200);
  assert.equal((await call('account','outsider')).data.subscriptions[0].ownerId,users.editor.id);
  assert.equal((await call('join','editor',{code:invite})).status,200);
  assert.equal((await call('account','editor')).data.subscriptions[0].canEdit,true);
  assert.equal((await call('operations','editor',{...shared,id:randomUUID(),kind:'remove'})).status,200);
  assert.equal((await call('account','viewer')).data.subscriptions[0].tags['123'],undefined);
  assert.equal((await call('operations','editor',shared)).status,200);
  assert.equal((await call('account')).data.own.tags['123'],undefined);
  const sameId=operation('Same identifier',{listId});
  assert.equal((await call('operations','editor',sameId)).status,200);
  const ownCopy={...sameId};delete ownCopy.listId;
  assert.equal((await call('operations','editor',ownCopy)).status,200);
  assert.equal((await call('account','editor')).data.own.tags['123']['Same identifier'],'#123456');
  await call('member','owner',{userId:users.editor.id,action:'viewer'});
  assert.equal((await call('operations','editor',sameId)).status,403);
  assert.equal((await call('shared-operations','editor',sharedEndpoint)).status,403);
  assert.equal((await call('account','editor')).data.subscriptions[0].canEdit,false);
  await call('member','owner',{userId:users.editor.id,action:'editor'});
  blocked.add(users.owner.id);
  assert.equal((await call('operations','editor',operation('Blocked owner',{listId}))).status,403);
  blocked.delete(users.owner.id);
  for(const action of ['remove','ban']) {
    await call('member','owner',{userId:users.editor.id,action});
    assert.equal((await call('operations','editor',operation('Inactive',{listId}))).status,403);
    assert.equal((await call('member','owner',{userId:users.editor.id,action:'editor'})).status,409);
    const member=(await call('members')).data.members.find(member=>member.id===users.editor.id);
    assert.equal(member.role,'viewer');
    if(action==='ban') {
      assert.equal((await call('join','editor',{code:invite})).status,403);
      await call('member','owner',{userId:users.editor.id,action:'unban'});
      assert.equal((await call('operations','editor',operation('Unbanned',{listId}))).status,403);
    }
    assert.equal((await call('join','editor',{code:invite})).status,200);
    assert.equal((await call('account','editor')).data.subscriptions[0].canEdit,false);
    await call('member','owner',{userId:users.editor.id,action:'editor'});
  }
  await call('leave','editor',{listId});
  assert.equal((await call('operations','editor',operation('Left',{listId}))).status,403);
  await call('join','editor',{code:invite});
  assert.equal((await call('account','editor')).data.subscriptions[0].canEdit,false);
});

test('An editor loses write access when revoked while the request body is still arriving',async t=>{
  let reading;
  const readStarted=new Promise(resolve=>{reading=resolve;});
  const {call,users,tokens,base,listId,invite}=await editorFixture(t,{onRead:req=>{if(req.url.endsWith('/operations'))reading();}});
  await call('join','editor',{code:invite});await call('member','owner',{userId:users.editor.id,action:'editor'});
  let request;
  const responsePromise=new Promise((resolve,reject)=>{
    request=http.request(base+'operations',{method:'POST',headers:{'Content-Type':'application/json',Authorization:`Bearer ${tokens.editor}`}},res=>{
      let text='';res.on('data',chunk=>{text+=chunk;});res.on('end',()=>resolve({status:res.statusCode,data:JSON.parse(text)}));
    });request.on('error',reject);request.flushHeaders();
  });
  await readStarted;
  await call('member','owner',{userId:users.editor.id,action:'viewer'});
  request.end(JSON.stringify({id:randomUUID(),listId,userId:'123',label:'Revoked during upload',color:'#abcdef',kind:'add'}));
  const response=await responsePromise;
  assert.equal(response.status,403);assert.equal(response.data.error.code,'client_tags_write_denied');
  assert.deepEqual((await call('account')).data.own.tags,{});
});

test('Bulk user IDs preserve strings, deduplicate delimiters and reject invalid or oversized input',async()=>{
  const {parseUserIds,MAX_BULK_USERS}=await import('../../src/moggcordplugins/clientTags/core.ts');
  assert.equal(MAX_BULK_USERS,1000);
  assert.deepEqual(parseUserIds(' , 000123\n123;000123\r\n12345678901234567890, '),{userIds:['000123','123','12345678901234567890'],duplicates:1});
  assert.deepEqual(parseUserIds('123,123;123\n123'),{userIds:['123'],duplicates:3});
  for(const text of ['', ' \r\n , ; ', '123\ninvalid\n456', '1e10', '<@123>', '-123', '123456789012345678901', '123 456x']) assert.throws(()=>parseUserIds(text));
  const limit=Array.from({length:MAX_BULK_USERS},(_,index)=>String(index));
  assert.equal(parseUserIds(limit.join('\n')).userIds.length,MAX_BULK_USERS);
  assert.equal(parseUserIds([...limit,...limit].join(',')).duplicates,MAX_BULK_USERS);
  assert.throws(()=>parseUserIds([...limit,'1000'].join('\n')));
});

test('Batches synchronize owner and editor tags, preserve target isolation and recheck permission before replays',async t=>{
  const {call,users,blocked,listId,invite}=await editorFixture(t);
  for(const name of ['editor','viewer']) await call('join',name,{code:invite});
  const operations=Array.from({length:50},(_,index)=>({id:randomUUID(),userId:`000${index}`,label:'Gemeinsam',color:'#abcdef',kind:'add'}));
  const denied=await call('batch-operations','editor',{listId,operations});
  assert.equal(denied.status,403);assert.equal(denied.data.error.code,'client_tags_write_denied');
  assert.deepEqual((await call('account')).data.own.tags,{});
  await call('member','owner',{userId:users.editor.id,action:'editor'});
  assert.equal((await call('batch-operations','editor',{listId,operations})).status,200);
  assert.equal((await call('batch-operations','editor',{listId,operations})).status,200);
  const expected=Object.fromEntries(operations.map(op=>[op.userId,{[op.label]:op.color}]));
  assert.deepEqual((await call('account')).data.own.tags,expected);
  assert.deepEqual((await call('account','viewer')).data.subscriptions[0].tags,expected);
  assert.deepEqual((await call('account','editor')).data.own.tags,{});
  assert.equal((await call('batch-operations','editor',{operations})).status,200);
  assert.deepEqual((await call('account','editor')).data.own.tags,expected);
  assert.equal((await call('batch-operations','viewer',{listId,operations})).status,403);
  assert.equal((await call('batch-operations','editor',{listId:randomUUID(),operations})).status,403);
  blocked.add(users.owner.id);
  assert.equal((await call('batch-operations','editor',{listId,operations})).status,403);
  blocked.delete(users.owner.id);
  await call('member','owner',{userId:users.editor.id,action:'viewer'});
  const replay=await call('batch-operations','editor',{listId,operations});
  assert.equal(replay.status,403);assert.equal(replay.data.error.code,'client_tags_write_denied');
  assert.deepEqual((await call('account')).data.own.tags,expected);
});

test('A malformed, oversized or mixed-target batch never writes its valid prefix',async t=>{
  const {call,db,listId}=await editorFixture(t);
  const operation={id:randomUUID(),userId:'123',label:'Valid prefix',color:'#abcdef',kind:'add'};
  const invalidBodies=[null,[],{}, {operations:[]}, {operations:{}}, {operations:[operation,null]}, {operations:[operation,{...operation,id:randomUUID(),userId:'invalid'}]},
    {operations:Array.from({length:51},()=>({...operation,id:randomUUID()}))}, {listId:'invalid',operations:[operation]},
    {operations:[{...operation,listId}]}, {listId,operations:[operation,{...operation,id:randomUUID(),listId:randomUUID()}]}];
  for(const body of invalidBodies) assert.equal((await call('batch-operations','owner',body)).status,400);
  assert.equal((await call('operations','owner',null)).status,400);
  const oversized={operations:[operation],padding:'漢'.repeat(6000)};
  assert(JSON.stringify(oversized).length<16384);
  assert(Buffer.byteLength(JSON.stringify(oversized))>16384);
  assert.equal((await call('batch-operations','owner',oversized)).status,413);
  assert.equal(db.prepare('SELECT count(*) AS n FROM client_tag_values').get().n,0);
  assert.equal(db.prepare('SELECT count(*) AS n FROM client_tag_operations').get().n,0);
});

test('Quota failures roll back every value and idempotency key in an entire batch',async t=>{
  const {call,db,listId}=await editorFixture(t);
  db.prepare("WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<49999) INSERT INTO client_tag_values SELECT ?,CAST(i AS TEXT),'Quota','#abcdef' FROM n").run(listId);
  const operations=['60000','60001'].map(userId=>({id:randomUUID(),userId,label:'Quota',color:'#123456',kind:'add'}));
  const rejected=await call('batch-operations','owner',{operations});
  assert.equal(rejected.status,409);assert.equal(rejected.data.error.code,'client_tags_list_full');
  assert.equal(db.prepare('SELECT count(*) AS n FROM client_tag_values').get().n,49999);
  assert.equal(db.prepare('SELECT count(*) AS n FROM client_tag_operations').get().n,0);
  assert.equal(db.prepare("SELECT count(*) AS n FROM client_tag_values WHERE user_id IN ('60000','60001')").get().n,0);
  db.prepare("DELETE FROM client_tag_values WHERE list_id=? AND user_id='1'").run(listId);
  assert.equal((await call('batch-operations','owner',{operations})).status,200);
  assert.equal((await call('batch-operations','owner',{operations})).status,200);
  assert.equal(db.prepare('SELECT count(*) AS n FROM client_tag_values').get().n,50000);
  assert.equal(db.prepare('SELECT count(*) AS n FROM client_tag_operations').get().n,2);
  const mixed=[{...operations[0],id:randomUUID(),kind:'remove'},...['70000','70001'].map(userId=>({...operations[0],id:randomUUID(),userId}))];
  assert.equal((await call('batch-operations','owner',{operations:mixed})).status,409);
  assert.equal(db.prepare("SELECT color FROM client_tag_values WHERE list_id=? AND user_id='60000' AND label='Quota'").get(listId).color,'#123456');
  assert.equal(db.prepare("SELECT count(*) AS n FROM client_tag_values WHERE user_id IN ('70000','70001')").get().n,0);
  assert.equal(db.prepare('SELECT count(*) AS n FROM client_tag_operations').get().n,2);
});

test('Shared batch permission is checked after the complete body arrives',async t=>{
  let reading;
  const readStarted=new Promise(resolve=>{reading=resolve;});
  const {call,users,tokens,base,listId,invite}=await editorFixture(t,{onRead:req=>{if(req.url.endsWith('/batch-operations'))reading();}});
  await call('join','editor',{code:invite});await call('member','owner',{userId:users.editor.id,action:'editor'});
  let request;
  const responsePromise=new Promise((resolve,reject)=>{
    request=http.request(base+'batch-operations',{method:'POST',headers:{'Content-Type':'application/json',Authorization:`Bearer ${tokens.editor}`}},res=>{
      let text='';res.on('data',chunk=>{text+=chunk;});res.on('end',()=>resolve({status:res.statusCode,data:JSON.parse(text)}));
    });request.on('error',reject);request.flushHeaders();
  });
  await readStarted;
  await call('member','owner',{userId:users.editor.id,action:'viewer'});
  request.end(JSON.stringify({listId,operations:['123','456'].map(userId=>({id:randomUUID(),userId,label:'Revoked batch',color:'#abcdef',kind:'add'}))}));
  const response=await responsePromise;
  assert.equal(response.status,403);assert.equal(response.data.error.code,'client_tags_write_denied');
  assert.deepEqual((await call('account')).data.own.tags,{});
  assert.deepEqual((await call('account','editor')).data.own.tags,{});
});
