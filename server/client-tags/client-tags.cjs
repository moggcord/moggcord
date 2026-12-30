/* Copyright (c) 2026 Moggcord contributors. SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const random=()=>crypto.randomBytes(32).toString('base64url');
const sha=value=>crypto.createHash('sha256').update(value).digest('hex');
const fail=(status,code)=>Object.assign(new Error(code),{status,code});
const uuid=value=>typeof value==='string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
const MAX_BATCH_OPERATIONS=50, MAX_REQUEST_BYTES=16384;

function createClientTags({ db, json, readJson, requireUser, rateLimit, blocked = () => false }) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS client_tag_lists(id TEXT PRIMARY KEY, owner_id TEXT NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE, name TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS client_tag_values(list_id TEXT NOT NULL REFERENCES client_tag_lists(id) ON DELETE CASCADE, user_id TEXT NOT NULL, label TEXT NOT NULL, color TEXT NOT NULL, PRIMARY KEY(list_id,user_id,label));
    CREATE TABLE IF NOT EXISTS client_tag_operations(list_id TEXT NOT NULL REFERENCES client_tag_lists(id) ON DELETE CASCADE, id TEXT NOT NULL, PRIMARY KEY(list_id,id));
    CREATE TABLE IF NOT EXISTS client_tag_members(list_id TEXT NOT NULL REFERENCES client_tag_lists(id) ON DELETE CASCADE, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, status TEXT NOT NULL CHECK(status IN ('active','removed','banned')), joined_at INTEGER NOT NULL, role TEXT NOT NULL DEFAULT 'viewer' CHECK(role IN ('viewer','editor')), PRIMARY KEY(list_id,user_id));
    CREATE TABLE IF NOT EXISTS client_tag_invites(hash TEXT PRIMARY KEY, list_id TEXT NOT NULL UNIQUE REFERENCES client_tag_lists(id) ON DELETE CASCADE);
    CREATE TABLE IF NOT EXISTS client_tag_tokens(hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, expires_at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS client_tag_devices(hash TEXT PRIMARY KEY, code TEXT NOT NULL UNIQUE, expires_at INTEGER NOT NULL, user_id TEXT REFERENCES users(id) ON DELETE CASCADE);
  `);
  if(!db.prepare('PRAGMA table_info(client_tag_members)').all().some(column=>column.name==='role'))
    db.exec("ALTER TABLE client_tag_members ADD COLUMN role TEXT NOT NULL DEFAULT 'viewer' CHECK(role IN ('viewer','editor'))");
  const transaction = fn => { db.exec('BEGIN IMMEDIATE'); try { const result=fn(); db.exec('COMMIT'); return result; } catch(error) { db.exec('ROLLBACK'); throw error; } };
  const bearer = req => /^Bearer ([\w-]{43})$/.exec(req.headers.authorization || '')?.[1];
  const ownerList = user => {
    let list=db.prepare('SELECT * FROM client_tag_lists WHERE owner_id=?').get(user.id);
    if(!list) { db.prepare('INSERT INTO client_tag_lists VALUES(?,?,?)').run(crypto.randomUUID(),user.id,`${user.username}s Tags`); list=db.prepare('SELECT * FROM client_tag_lists WHERE owner_id=?').get(user.id); }
    return list;
  };
  const identity = req => {
    const token=bearer(req);
    const user=token && db.prepare('SELECT u.id,u.username FROM client_tag_tokens t JOIN users u ON u.id=t.user_id WHERE t.hash=? AND t.expires_at>?').get(sha(token),Date.now());
    if(!user || blocked(user.id)) throw fail(401,'client_tags_sign_in_required');
    return user;
  };
  const snapshot = (list,canEdit) => {
    const tags={};
    for(const row of db.prepare('SELECT user_id,label,color FROM client_tag_values WHERE list_id=? ORDER BY user_id,label').all(list.id)) { tags[row.user_id]??={}; tags[row.user_id][row.label]=row.color; }
    return {id:list.id,name:list.name,ownerId:list.owner_id,canEdit,tags};
  };
  const labelOkay = value => typeof value==='string' && value.trim()===value && value.length>0 && value.length<=40 && !/[\x00-\x1f\x7f]/.test(value) && !['__proto__','constructor','prototype'].includes(value);
  const prefix='/api/plugins/clienttags/';
  async function handle(req,res,url,origin) {
    const route=url.pathname;
    if(route==='/client-tags' || route==='/client-tags.js') {
      if(req.method!=='GET') throw fail(405,'method_not_allowed');
      res.setHeader('X-Robots-Tag','noindex');
      res.writeHead(200,{'Content-Type':route.endsWith('.js')?'text/javascript; charset=utf-8':'text/html; charset=utf-8','Cache-Control':'no-store'});
      res.end(fs.readFileSync(path.join(__dirname,route.endsWith('.js')?'client-tags-page.js':'client-tags-page.html'))); return true;
    }
    if(!route.startsWith(prefix)) return false;
    const allowedOrigins=new Set([origin,'https://discord.com','https://canary.discord.com','https://ptb.discord.com']);
    const suppliedOrigin=req.headers.origin;
    if(suppliedOrigin && !allowedOrigins.has(suppliedOrigin)) throw fail(403,'origin_invalid');
    if(suppliedOrigin && suppliedOrigin!==origin) { res.setHeader('Access-Control-Allow-Origin',suppliedOrigin); res.setHeader('Vary','Origin'); }
    if(req.method==='OPTIONS') {
      if(!suppliedOrigin || !['GET','POST'].includes(req.headers['access-control-request-method'])) throw fail(403,'origin_invalid');
      res.writeHead(204,{'Access-Control-Allow-Methods':'GET, POST','Access-Control-Allow-Headers':'Authorization, Content-Type','Access-Control-Max-Age':'600'});res.end();return true;
    }
    rateLimit(req,'client-tags',3600);
    const action=route.slice(prefix.length);
    if(action==='device/start' && req.method==='POST') {
      rateLimit(req,'client-tags-pair',10);
      await readJson(req,1024);
      db.prepare('DELETE FROM client_tag_devices WHERE expires_at<?').run(Date.now());
      const device=random(), code=crypto.randomBytes(6).toString('hex').toUpperCase();
      db.prepare('INSERT INTO client_tag_devices VALUES(?,?,?,NULL)').run(sha(device),code,Date.now()+10*60_000);
      json(res,200,{deviceCode:device,userCode:code,verificationUrl:`${origin}/client-tags?code=${code}`,expiresIn:600});return true;
    }
    if(action==='device/approve' && req.method==='POST') {
      if(req.headers.origin!==origin || req.headers['x-moggcord-request']!=='1') throw fail(403,'origin_invalid');
      const user=requireUser(req);rateLimit(req,'client-tags-approve',10);
      const {code}=await readJson(req,1024);
      if(typeof code!=='string' || !/^[A-F0-9]{12}$/.test(code)) throw fail(400,'client_tags_code_invalid');
      const result=db.prepare('UPDATE client_tag_devices SET user_id=? WHERE code=? AND expires_at>? AND user_id IS NULL').run(user.id,code,Date.now());
      if(!result.changes) throw fail(400,'client_tags_code_invalid');
      json(res,200,{approved:true});return true;
    }
    if(action==='device/poll' && req.method==='GET') {
      const token=bearer(req), device=token && db.prepare('SELECT * FROM client_tag_devices WHERE hash=? AND expires_at>?').get(sha(token),Date.now());
      if(!device) throw fail(401,'client_tags_code_expired');
      if(!device.user_id) { json(res,200,{pending:true});return true; }
      if(blocked(device.user_id)) throw fail(403,'account_banned');
      const accessToken=random();
      transaction(()=>{ db.prepare('DELETE FROM client_tag_devices WHERE hash=?').run(device.hash);db.prepare('INSERT INTO client_tag_tokens VALUES(?,?,?)').run(sha(accessToken),device.user_id,Date.now()+90*86400_000); });
      json(res,200,{token:accessToken});return true;
    }
    const user=identity(req), own=ownerList(user);
    if(action==='account' && req.method==='GET') {
      const subscriptions=db.prepare("SELECT l.*,u.username AS owner_name,m.role AS membership_role FROM client_tag_members m JOIN client_tag_lists l ON l.id=m.list_id JOIN users u ON u.id=l.owner_id WHERE m.user_id=? AND m.status='active' ORDER BY m.joined_at,l.id").all(user.id)
        .filter(list=>!blocked(list.owner_id)).map(list=>({...snapshot(list,list.membership_role==='editor'),ownerName:list.owner_name}));
      json(res,200,{user:{id:user.id,username:user.username},own:snapshot(own,true),subscriptions});return true;
    }
    if(['operations','shared-operations','batch-operations'].includes(action) && req.method==='POST') {
      const input=await readJson(req,MAX_REQUEST_BYTES);
      if(!input || typeof input!=='object' || Array.isArray(input)) throw fail(400,'client_tags_tag_invalid');
      const {listId}=input, operations=action==='batch-operations'?input.operations:[input];
      if((listId!==undefined && !uuid(listId)) || (action==='shared-operations' && !uuid(listId)) || !Array.isArray(operations) || !operations.length || operations.length>MAX_BATCH_OPERATIONS) throw fail(400,'client_tags_tag_invalid');
      for(const op of operations) {
        if(!op || typeof op!=='object' || Array.isArray(op) || !uuid(op.id) || typeof op.userId!=='string' || !/^\d{1,20}$/.test(op.userId) || !labelOkay(op.label) || typeof op.color!=='string' || !/^#[a-fA-F0-9]{6}$/.test(op.color) || !['add','remove'].includes(op.kind) || (op.listId!==undefined && op.listId!==listId)) throw fail(400,'client_tags_tag_invalid');
      }
      transaction(()=>{
        const target=db.prepare('SELECT * FROM client_tag_lists WHERE id=?').get(listId??own.id);
        const member=target && target.owner_id!==user.id ? db.prepare('SELECT status,role FROM client_tag_members WHERE list_id=? AND user_id=?').get(target.id,user.id) : null;
        if(!target || blocked(user.id) || blocked(target.owner_id) || (target.owner_id!==user.id && (member?.status!=='active' || member.role!=='editor'))) throw fail(403,'client_tags_write_denied');
        for(const op of operations) {
          const inserted=db.prepare('INSERT OR IGNORE INTO client_tag_operations VALUES(?,?)').run(target.id,op.id);
          if(!inserted.changes) continue;
          if(op.kind==='add') {
            const count=db.prepare('SELECT count(*) AS n FROM client_tag_values WHERE list_id=?').get(target.id).n;
            if(count>=50000 && !db.prepare('SELECT 1 FROM client_tag_values WHERE list_id=? AND user_id=? AND label=?').get(target.id,op.userId,op.label)) throw fail(409,'client_tags_list_full');
            db.prepare('INSERT INTO client_tag_values VALUES(?,?,?,?) ON CONFLICT(list_id,user_id,label) DO UPDATE SET color=excluded.color').run(target.id,op.userId,op.label,op.color);
          } else db.prepare('DELETE FROM client_tag_values WHERE list_id=? AND user_id=? AND label=?').run(target.id,op.userId,op.label);
        }
      });json(res,200,{ok:true});return true;
    }
    if(action==='invite' && req.method==='POST') {
      await readJson(req,1024);
      const code='MCT-'+random();
      db.prepare('INSERT INTO client_tag_invites VALUES(?,?) ON CONFLICT(list_id) DO UPDATE SET hash=excluded.hash').run(sha(code),own.id);
      json(res,200,{code});return true;
    }
    if(action==='join' && req.method==='POST') {
      const {code}=await readJson(req,1024);
      if(typeof code!=='string' || !/^MCT-[\w-]{43}$/.test(code)) throw fail(400,'client_tags_invite_invalid');
      const list=db.prepare('SELECT l.* FROM client_tag_invites i JOIN client_tag_lists l ON l.id=i.list_id WHERE i.hash=?').get(sha(code));
      if(!list || blocked(list.owner_id)) throw fail(404,'client_tags_invite_invalid');
      if(list.owner_id===user.id) throw fail(400,'client_tags_own_list');
      const member=db.prepare('SELECT status FROM client_tag_members WHERE list_id=? AND user_id=?').get(list.id,user.id);
      if(member?.status==='banned') throw fail(403,'client_tags_member_banned');
      if(!member && db.prepare('SELECT count(*) AS n FROM client_tag_members WHERE list_id=?').get(list.id).n>=5000) throw fail(409,'client_tags_members_full');
      db.prepare("INSERT INTO client_tag_members(list_id,user_id,status,joined_at,role) VALUES(?,?,'active',?,'viewer') ON CONFLICT(list_id,user_id) DO UPDATE SET role=CASE WHEN client_tag_members.status='active' THEN client_tag_members.role ELSE 'viewer' END,status='active'").run(list.id,user.id,Date.now());
      json(res,200,{joined:true});return true;
    }
    if(action==='members' && req.method==='GET') {
      const members=db.prepare('SELECT m.user_id AS id,u.username,m.status,m.role,m.joined_at AS joinedAt FROM client_tag_members m JOIN users u ON u.id=m.user_id WHERE list_id=? ORDER BY m.joined_at').all(own.id);
      json(res,200,{members});return true;
    }
    if(action==='member' && req.method==='POST') {
      const {userId,action:change}=await readJson(req,1024);
      if(!uuid(userId) || !['remove','ban','unban','editor','viewer'].includes(change)) throw fail(400,'client_tags_member_invalid');
      const member=db.prepare('SELECT status FROM client_tag_members WHERE list_id=? AND user_id=?').get(own.id,userId);
      if(!member) throw fail(404,'client_tags_member_missing');
      if(['editor','viewer'].includes(change)) {
        if(member.status!=='active') throw fail(409,'client_tags_member_inactive');
        db.prepare('UPDATE client_tag_members SET role=? WHERE list_id=? AND user_id=?').run(change,own.id,userId);
        json(res,200,{ok:true});return true;
      }
      if(member.status==='banned' && change==='remove') throw fail(409,'client_tags_use_unban');
      db.prepare("UPDATE client_tag_members SET status=?,role='viewer' WHERE list_id=? AND user_id=?").run(change==='ban'?'banned':'removed',own.id,userId);
      json(res,200,{ok:true});return true;
    }
    if(action==='leave' && req.method==='POST') {
      const {listId}=await readJson(req,1024);
      if(!uuid(listId)) throw fail(400,'client_tags_list_invalid');
      db.prepare("UPDATE client_tag_members SET status='removed',role='viewer' WHERE list_id=? AND user_id=? AND status='active'").run(listId,user.id);
      json(res,200,{ok:true});return true;
    }
    if(action==='logout' && req.method==='POST') {
      await readJson(req,1024);db.prepare('DELETE FROM client_tag_tokens WHERE hash=?').run(sha(bearer(req)));json(res,200,{ok:true});return true;
    }
    throw fail(404,'not_found');
  }
  return {handle};
}
module.exports={createClientTags};
