// Exercises the built React interface against a real isolated FastAPI/SQLite server.
// Run from frontend after npm run build: node --test src/approval-integration.test.js
import test from 'node:test';
import assert from 'node:assert/strict';
import {JSDOM} from 'jsdom';
import {readFileSync, readdirSync, mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {spawn} from 'node:child_process';
import {createServer} from 'node:net';
import {setTimeout as delay} from 'node:timers/promises';

async function until(fn, description, ms=10000) {
  const end = Date.now()+ms;
  while (Date.now()<end) {
    const result = await fn();
    if (result) return result;
    await delay(40);
  }
  throw new Error('Timed out waiting for '+description);
}
function button(root, text) {
  return [...root.querySelectorAll('button')].find(el=>el.textContent.trim()===text && !el.disabled);
}
async function click(root,text) {
  const target=await until(()=>button(root,text),text);
  target.click();
}
async function freePort() {
  const net=createServer();
  await new Promise((ok,fail)=>{net.once('error',fail);net.listen(0,'127.0.0.1',ok);});
  const port=net.address().port;
  await new Promise(ok=>net.close(ok));
  return port;
}

test('approval controls submit real decisions and reconcile after refresh', {timeout:45000}, async ()=>{
  const directory=mkdtempSync(join(tmpdir(),'aiolution-review-'));
  const port=await freePort(), origin='http://127.0.0.1:'+port;
  const server=spawn(process.env.PYTHON || 'python',['-m','uvicorn','backend.main:app','--host','127.0.0.1','--port',String(port)],{
    cwd:resolve('..'),env:{...process.env,AUTH_MODE:'demo',AI_MODE:'simulation',DATABASE_URL:'sqlite:///'+join(directory,'test.db')},stdio:'ignore'
  });
  const doms=[];
  const api=async(path,body)=>{
    const r=await fetch(origin+'/api'+path,body===undefined?{}:{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
    assert.ok(r.ok, path+': '+r.status);return r.json();
  };
  const waitStatus=(id,status)=>until(async()=>(await api('/workflows')).find(r=>r.id===id&&r.status===status),status);
  const open=()=>{
    const dom=new JSDOM('<!doctype html><div id="root"></div>',{url:origin,runScripts:'outside-only',pretendToBeVisual:true});
    doms.push(dom);
    // Exercise the HTTP polling fallback without requiring a WebSocket in JSDOM.
    dom.window.WebSocket=class {close(){}};
    dom.window.fetch=(url,opts)=>fetch(new URL(url,origin),opts);
    dom.window.AbortSignal=AbortSignal;
    dom.window.eval(readFileSync(join('dist/assets',readdirSync('dist/assets').find(x=>x.endsWith('.js'))),'utf8'));
    return dom;
  };
  try {
    await until(async()=>{try{return (await fetch(origin+'/api/config')).ok;}catch{return false;}},'server startup');
    const single=await api('/workflows',{title:'Single agent browser test',task:'ERROR timeout',scope:'single',agent:0});
    await waitStatus(single.id,'Awaiting Approval');
    let dom=open(), doc=dom.window.document;
    const nav=await until(()=>[...doc.querySelectorAll('nav button')].find(b=>b.textContent.startsWith('Approvals')&&b.textContent.includes('1')),'pending approvals');
    nav.click();
    await click(doc,'Approve & Continue');
    const approved=await waitStatus(single.id,'Completed');
    assert.equal(approved.stages[0].status,'Completed');
    await until(()=>doc.body.textContent.includes('No pending approvals.'),'approval removed from list');
    const multi=await api('/workflows',{title:'Two agent browser test',task:'ERROR timeout',scope:'diagnostics'});
    await waitStatus(multi.id,'Awaiting Approval');
    const pending=await until(()=>[...doc.querySelectorAll('.approval-item')].find(el=>el.textContent.includes('Two agent browser test')),'new approval card');
    const original=await waitStatus(multi.id,'Awaiting Approval');
    await click(pending,'Reject & Rework');
    const revised=await until(async()=>{
      const r=(await api('/workflows')).find(x=>x.id===multi.id);
      return r.status==='Awaiting Approval'&&r.version>original.version&&r;
    },'reworked approval');
    assert.equal(revised.cursor,0);
    assert.equal(revised.stages[1].status,'Idle');
    assert.equal(revised.history.filter(e=>e.decision==='reject').length,1);
    dom.window.close();
    dom=open();doc=dom.window.document;
    const approvals=await until(()=>[...doc.querySelectorAll('nav button')].find(b=>b.textContent.startsWith('Approvals')&&b.textContent.includes('1')),'persisted pending approval');
    approvals.click();
    const row=await until(()=>doc.querySelector('.approval-item .row-title'),'clickable approval entry');
    row.click();
    const currentStep=await until(()=>doc.querySelector('.step.current'),'current agent step');
    currentStep.click();
    const dialog=await until(()=>doc.querySelector('[role="dialog"]'),'agent details popup');
    await click(dialog,'Approve & Continue');
    dialog.querySelector('button[aria-label="Close dialog"]').click();
    const approvalsNav=await until(()=>[...doc.querySelectorAll('nav button')].find(b=>b.textContent.startsWith('Approvals')),'approvals navigation');
    approvalsNav.click();
    const second=await until(async()=>{
      const r=(await api('/workflows')).find(x=>x.id===multi.id);
      return r.status==='Awaiting Approval'&&r.cursor===1&&r;
    },'next stage');
    assert.equal(second.stages[0].status,'Completed');
    await until(()=>doc.querySelector('.approval-item')?.textContent.includes('Root Cause Analysis'),'next agent on dashboard');
    await click(doc,'Approve & Continue');
    await waitStatus(multi.id,'Completed');
    await until(()=>doc.body.textContent.includes('No pending approvals.'),'completed approval removed');
    assert.ok(!doc.querySelector('input[type=email]'));
  } finally {
    for(const dom of doms) dom.window.close();
    server.kill();
    await new Promise(ok=>{if(server.exitCode!==null)ok();else server.once('exit',ok);});
    rmSync(directory,{recursive:true,force:true});
  }
});
