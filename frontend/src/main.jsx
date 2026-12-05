import React, {useEffect, useRef, useState} from 'react';
import {createRoot} from 'react-dom/client';
import {
  Activity, ArrowDownToLine, ArrowRight, AudioLines, Bell, Bot, Check, ChevronDown,
  CircleHelp, ClipboardCheck, Code2, FileText, GitBranch, History, LayoutDashboard,
  ListChecks, Menu, Moon, Plus, Radar, Rocket, ScanSearch, Settings, Sun, Workflow, X,
  ChartNoAxesCombined, Cpu, FlaskConical, ShieldCheck, Zap
} from 'lucide-react';
import './style.css';
import {mergeRuns} from './workflow-state.js';

const agentIcons = [Radar, ScanSearch, Code2, Rocket, FlaskConical, GitBranch, FileText, ChartNoAxesCombined];
const colors = ['cyan', 'violet', 'blue', 'amber', 'mint', 'pink', 'indigo', 'orange'];
const navigation = [
  ['Overview', LayoutDashboard], ['Workflows', Workflow], ['Approvals', ClipboardCheck],
  ['Execution History', History], ['Reports', ChartNoAxesCombined], ['Settings', Settings]
];
const fallback = [
  ['Error Detection','Observability'], ['Root Cause Analysis','Diagnostics'], ['Code Resolution','Engineering'],
  ['Deployment','Release operations'], ['QA Testing','Quality assurance'], ['Repository Management','Version control'],
  ['Technical Documentation','Knowledge base'], ['Reporting and Presentation','Business intelligence']
].map(([name,category])=>({name,category}));
const time = date => new Date(date).toLocaleString();
const tone = status => status.toLowerCase().replaceAll(' ', '-');

async function request(path, body) {
  const response = await fetch('/api' + path, {
    cache:'no-store', credentials:'same-origin',
    signal:AbortSignal.timeout(15000),
    ...(body === undefined ? {} : {method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(body)})
  });
  let result;
  try { result = await response.json(); }
  catch { throw new Error('The server returned an unexpected response. Refresh the preview and try again.'); }
  if (!response.ok) {
    const error = new Error(typeof result.detail === 'string' ? result.detail : 'Check your input and try again.');
    error.status = response.status;
    throw error;
  }
  return result;
}

function Status({children}) {
  return <span className={'status ' + tone(children)}><i/>{children}</span>;
}

function ReviewControls({busy, onDecision, item, stage, agentName}) {
  const [comment, setComment] = useState('');
  const [decisionError, setDecisionError] = useState('');
  async function decide(action) {
    setDecisionError('');
    try { await onDecision(action, comment); }
    catch (err) { setDecisionError(err.message); }
  }
  return <>
    <details className="review-details">
      <summary>Task details and supervisor validation</summary>
      <dl><dt>Workflow ID</dt><dd>{item.id}</dd><dt>Task ID</dt><dd>{item.id}:{item.cursor + 1}</dd>
        <dt>Agent</dt><dd>{agentName}</dd>
        <dt>Supervisor validation</dt><dd>{stage.validation?.message || [...item.history].reverse().find(event=>event.actor==='Supervisor' && event.message.includes('Validated response format'))?.message || 'Validation details unavailable'}</dd></dl>
      <strong>Input / supporting evidence</strong><pre>{item.task}</pre>
      {stage.review_feedback && <p>Reviewer feedback: {stage.review_feedback}</p>}
      <strong>Agent output</strong><pre>{stage.result?.body || 'No output available'}</pre>
    </details>
    <label>Reviewer comments
      <textarea rows={2} maxLength={500} value={comment} onChange={event=>setComment(event.target.value)}
        placeholder="Optional comment for the audit history"/>
    </label>
    <div className="action-row">
      <button type="button" className="primary" disabled={busy} onClick={()=>decide('approve')}>{busy ? 'Saving…' : 'Approve & Continue'}</button>
      <button type="button" className="secondary" disabled={busy} onClick={()=>decide('reject')}>Reject & Rework</button>
    </div>
    {decisionError && <p className="error" role="alert">{decisionError}</p>}
  </>;
}

function App() {
  const [config,setConfig] = useState(null);
  const [runs,setRuns] = useState([]);
  const [page,setPage] = useState('Overview');
  const [selected,setSelected] = useState(null);
  const [modal,setModal] = useState(null);
  const [agent,setAgent] = useState(null);
  const [agentRunId,setAgentRunId] = useState(null);
  const [notice,setNotice] = useState('');
  const [light,setLight] = useState(localStorage.getItem('theme') === 'light');
  const [online,setOnline] = useState(false);
  const [mobile,setMobile] = useState(false);
  const [error,setError] = useState('');
  const [busy,setBusy] = useState(false);
  const mutationInFlight = useRef(false);
  const [reason,setReason] = useState('');
  const [title,setTitle] = useState('');
  const [task,setTask] = useState('');
  const [scope,setScope] = useState('full');
  const [singleAgent,setSingleAgent] = useState(0);
  const [token,setToken] = useState('');
  const [login,setLogin] = useState(false);

  async function load() {
    try {
      const value = await request('/config');
      setConfig(value);
      setLogin(false);
      setRuns(await request('/workflows'));
    } catch (err) {
      if (err.message === 'Sign in to continue.') setLogin(true);
      else setError(err.message);
    }
  }
  useEffect(()=>{load();},[]);
  useEffect(()=>{
    document.documentElement.dataset.theme = light ? 'light' : 'dark';
    localStorage.setItem('theme', light ? 'light' : 'dark');
  },[light]);
  useEffect(()=>{
    if (!config || login) return;
    let socket, retry, closed = false;
    function connect(){
      socket = new WebSocket((location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/ws');
      socket.onopen = ()=>setOnline(true);
      socket.onmessage = event=>{ if (!closed) { try { const incoming=JSON.parse(event.data); setRuns(current=>mergeRuns(current,incoming)); } catch { /* HTTP polling will reconcile. */ } } };
      socket.onclose = ()=>{
        setOnline(false);
        if (!closed) retry = setTimeout(connect, 1800);
      };
    }
    connect();
    // Keep workflow state current even if the preview proxy interrupts WebSockets.
    let polling = false;
    const poll = setInterval(async ()=>{
      if (polling) return;
      polling = true;
      try { const incoming = await request('/workflows'); if (!closed) setRuns(current=>mergeRuns(current,incoming)); }
      catch { /* Mutations report their own errors; polling retries. */ }
      finally { polling = false; }
    }, 2000);
    return ()=>{closed = true; clearInterval(poll); clearTimeout(retry); socket?.close();};
  },[config,login]);

  const agents = config?.agents || fallback;
  const run = runs.find(item=>item.id === selected) || runs[0];
  const approvals = runs.filter(item=>item.status === 'Awaiting Approval');
  const completed = runs.filter(item=>item.status === 'Completed').length;
  const active = runs.filter(item=>['Running','Awaiting Approval','Paused'].includes(item.status)).length;
  const actions = {
    Running:['pause','cancel'], 'Awaiting Approval':['pause','cancel'],
    Paused:['resume','cancel'], Failed:['retry','restart','cancel'], Cancelled:['restart'], Completed:['restart']
  };
  const average = completed ? Math.round(runs.filter(item=>item.status==='Completed').reduce((sum,item)=>
    sum + (new Date(item.history.at(-1).at) - new Date(item.created))/1000,0)/completed) : null;
  const canWrite = config?.role === 'operator';
  const review = run?.stages[run.cursor];

  const agentRun = runs.find(item=>item.id === agentRunId);
  const agentStage = agentRun?.stages.find(stage=>stage.agent === agent);

  function go(next) {setPage(next); setMobile(false); setError(''); setNotice('');}
  function openAgent(index) {
    setAgent(index); setAgentRunId(run?.id); setError(''); setNotice(''); setModal('agent');
  }
  function closeModal() {
    setModal(null); setError(''); setNotice('');
  }
  function openRun(id){setSelected(id);setReason('');go('Workflows');}
  async function mutate(path, body, navigate = true, keepModal = false) {
    if (mutationInFlight.current) return;
    mutationInFlight.current = true;
    setBusy(true);setError('');setNotice('');
    try{
      const result = await request(path,body);
      setRuns(current=>mergeRuns(current,[result]));
      if (!keepModal) setModal(null);
      if (navigate) openRun(result.id);
      else setReason('');
      return result;
    }catch(err){
      setError(err.name === 'TimeoutError' ? 'The server did not respond. Refresh the workflow before trying again.' : err.message);
      try { const incoming = await request('/workflows'); setRuns(current=>mergeRuns(current,incoming)); } catch { /* Keep the original error visible. */ }
      if (keepModal) throw new Error(err.name === 'TimeoutError' ? 'The server did not respond. Refresh the workflow before trying again.' : err.message);
    }
    finally{mutationInFlight.current = false;setBusy(false);}
  }

  function reviewControls(item, stage) {
    if (!canWrite || item?.status !== 'Awaiting Approval' || !stage || stage.status !== 'Awaiting Approval' || item.stages[item.cursor]?.agent !== stage.agent) return null;
    return <ReviewControls key={item.id + ':' + item.version} busy={busy} item={item} stage={stage} agentName={agents[stage.agent].name} onDecision={async (action, reason)=>{
      const result = await mutate('/workflows/'+item.id+'/'+action, {version:item.version, reason}, false, true);
      if (result) {
        const message = action === 'reject' ? 'Rejected. The Supervisor returned this task to the same agent for rework.'
          : result.status === 'Completed' ? 'Approved. The workflow is complete.'
          : 'Approved. The Supervisor delegated the next stage to ' + agents[result.stages[result.cursor].agent].name + '.';
        setNotice(message);
      }
    }}/>;
  }

  function cards(){
    return <div className="agent-grid">{agents.map((item,index)=>{
      const Icon = agentIcons[index];
      const stage = run?.stages.find(entry=>entry.agent === index);
      return <button className="agent-card" key={item.name} onClick={()=>openAgent(index)}>
        <div className="agent-top"><span className={'agent-icon '+colors[index]}><Icon size={21}/></span>
        <span className="agent-id">AGENT {String(index+1).padStart(2,'0')}</span></div>
        <h3>{item.name}</h3><p>{item.category}</p>
        <footer><Status>{stage?.status || 'Idle'}</Status><ArrowRight size={15}/></footer>
      </button>;
    })}</div>;
  }
  function runList(items, reports=false){
    return items.length ? <div className="rows">{items.map(item=><div className="run-row" key={item.id}>
      <button className="row-title" onClick={()=>openRun(item.id)}><strong>{item.title}</strong><small>{time(item.created)}</small></button>
      <Status>{item.status}</Status>
      {reports && <a className="icon-button" href={'/api/workflows/'+item.id+'/report'} aria-label={'Download '+item.title}><ArrowDownToLine size={17}/></a>}
    </div>)}</div> : <div className="empty"><ListChecks size={26}/><p>No {reports ? 'reports' : 'workflows'} yet.</p></div>;
  }

  if(login) return <div className="login"><form className="panel dialog" onSubmit={async event=>{
    event.preventDefault();setError('');
    try{await request('/login',{token});setToken('');await load();}catch(err){setError(err.message);}
  }}><h1>Sign in to AIOLUTION</h1><label>Access token<input type="password" required value={token} onChange={e=>setToken(e.target.value)}/></label>{error && <p role="alert">{error}</p>}<button className="primary">Sign in</button></form></div>;

  return <div className="app">
    <aside className={mobile?'sidebar mobile-show':'sidebar'}>
      <button className="brand" onClick={()=>go('Overview')}><span className="brand-mark"><AudioLines size={23}/></span><span><strong>AIOLUTION<span>.</span></strong><small>Agentic AI Platform</small></span></button>
      <div className="nav-label">WORKSPACE</div>
      <nav>{navigation.map(([name,Icon])=><button className={page===name?'nav active':'nav'} key={name} onClick={()=>go(name)}><Icon size={18}/>{name}{name==='Approvals' && approvals.length>0 && <b>{approvals.length}</b>}</button>)}</nav>
      <div className="side-bottom"><div className="system"><i/> System operational</div><button className="profile" onClick={()=>go('Settings')}><span className="avatar">SP</span><span><strong>Sunita Panicker</strong><small>Founder · AIOLUTION</small></span><ChevronDown size={14}/></button></div>
    </aside>
    <main>
      <header className="topbar"><div className="crumb"><button className="icon-button mobile-menu" aria-label="Toggle navigation" onClick={()=>setMobile(!mobile)}><Menu size={19}/></button><span>Workspace</span><span>/</span><strong>{page}</strong></div>
      <div className="toolbar"><span className="live"><i className={online?'':'offline'}/>{online?'Live connection':'Reconnecting'}</span><button className="icon-button" aria-label="Toggle color theme" onClick={()=>setLight(!light)}>{light?<Moon size={18}/>:<Sun size={18}/>}</button><button className="icon-button" aria-label="View approvals" onClick={()=>go('Approvals')}><Bell size={18}/></button></div></header>
      <div className="content">
        <div className="heading"><div><div className="eyebrow"><span/> {page === 'Overview' ? 'CONTROL CENTER' : 'SUPERVISOR CONSOLE'}</div><h1>{page === 'Overview' ? 'Supervisor Dashboard' : page}</h1><p>{({
          Overview:'Orchestrate, monitor, and manage your AI agent workforce.',
          Workflows:'Follow each agent handoff and manage the workflow lifecycle.',
          Approvals:'Review agent output before the Supervisor advances the workflow.',
          'Execution History':'Browse recorded workflow runs and their audit trails.',
          Reports:'Download workflow evidence, agent outputs, and decisions.',
          Settings:'Review the active AI provider, access role, and appearance.'
        })[page]}</p></div>{canWrite && <button className="primary new" onClick={()=>{setError('');setModal('new');}}><Plus size={18}/> New Workflow</button>}</div>
        {notice && !modal && <p className="review-notice" role="status">{notice}</p>}
        {error && !modal && <div className="error" role="alert">{error}<button className="icon-button" aria-label="Dismiss error" onClick={()=>setError('')}><X size={16}/></button></div>}
        {page==='Overview' && <>
          <section className="hero">
            <div className="hero-info"><div className="hero-label"><Cpu size={14}/> ORCHESTRATION ENGINE</div>
            <h2>Intelligent Supervisor</h2><p>One central coordinator for eight specialized AI agents. Track every handoff and stay in control with human approvals.</p>
            <div className="hero-controls">{canWrite && <button className="hero-button" disabled={busy} onClick={()=>mutate('/demo',{})}><Zap size={16}/> Run demo workflow <ArrowRight size={15}/></button>}<span className="mode"><i/> {config?.mode==='simulation'||!config ? 'Simulation mode' : config.mode.toUpperCase()+' mode'}</span></div></div>
            <div className="orb-art" aria-hidden="true"><span className="orbit o1"/><span className="orbit o2"/><span className="orbit o3"/><span className="sat sat1"><Activity size={18}/></span><span className="sat sat2"><ShieldCheck size={18}/></span><span className="sat sat3"><Workflow size={17}/></span><span className="orb"><Bot size={48} strokeWidth={1.4}/></span></div>
          </section>
          <div className="stats">{[[Workflow,'Active workflows',active,'violet'],[Bot,'Registered agents',agents.length,'cyan'],[ClipboardCheck,'Pending approvals',approvals.length,'amber'],[Check,'Completed runs',completed,'mint']].map(([Icon,label,value,color])=><div className="stat" key={label}><span className={'agent-icon '+color}><Icon size={19}/></span><div><span>{label}</span><strong>{value}</strong></div></div>)}</div>
          <section><div className="section-heading"><div><h2>Agent workforce</h2><p>{run?'Status for '+run.title:'Eight specialists connected through the Supervisor.'}</p></div><span className="count">{agents.length} agents</span></div>{cards()}</section>
          <section className="panel recent"><div className="section-heading"><div><h2>Recent workflows</h2><p>{average === null ? 'Average completion time appears after the first completed run.' : 'Average completion time · '+average+' s, including approvals'}</p></div><button className="text-button" onClick={()=>go('Execution History')}>View history <ArrowRight size={15}/></button></div>{runList(runs.slice(0,4))}</section>
        </>}
        {page==='Workflows' && <>{run ? <div className="workflow-layout">
          <section className="panel"><label>Select workflow<select value={run.id} onChange={e=>{setSelected(e.target.value);setReason('');}}>{runs.map(item=><option key={item.id} value={item.id}>{item.title}</option>)}</select></label>
          <div className="section-heading"><h2>{run.title}</h2><Status>{run.status}</Status></div>
          <div className="pipeline">{run.stages.map((stage,i)=>{const Icon=agentIcons[stage.agent];return <button key={stage.agent} className={i===run.cursor?'step current':'step'} onClick={()=>openAgent(stage.agent)}><span className={'agent-icon '+colors[stage.agent]}><Icon size={18}/></span><strong>{agents[stage.agent].name}</strong><Status>{stage.status}</Status></button>;})}</div>
          <h3>{review.result ? 'Current agent output' : 'Current stage'}</h3>
          {review.result ? <><span className="count">{review.result.mode}</span>{review.result.severity && <span className={'severity '+tone(review.result.severity)}>{review.result.severity} severity</span>}<pre>{review.result.body}</pre></> : <p>{agents[review.agent].name}</p>}
          {reviewControls(run, review)}
          {canWrite && <>{run.status !== 'Awaiting Approval' && <label>Decision note<input placeholder="Optional reason for the audit trail" maxLength={500} value={reason} onChange={e=>setReason(e.target.value)}/></label>}<div className="action-row">{actions[run.status]?.map(action=><button disabled={busy} key={action} className={action==='approve'?'primary':'secondary'} onClick={()=>mutate('/workflows/'+run.id+'/'+action,{version:run.version,reason},action==='restart')}>{action}</button>)}</div></>}
          <a className="text-button download" href={'/api/workflows/'+run.id+'/report'}><ArrowDownToLine size={17}/> Download results</a></section>
          <section className="panel audit"><h2>Activity log</h2>{[...run.history].reverse().map((event,i)=><article key={i}><i/><div><strong>{event.actor}</strong><p>{event.message}</p><small>{time(event.at)}</small></div></article>)}</section>
        </div> : <section className="panel empty"><Workflow size={28}/><p>Submit a workflow or run the checkout incident demo.</p>{canWrite && <button className="primary" disabled={busy} onClick={()=>mutate('/demo',{})}>Run demo workflow</button>}</section>}</>}
        {page==='Approvals' && <section className="panel">{approvals.length ? approvals.map(item=>{
          const stage = item.stages[item.cursor];
          return <article className="approval-item" key={item.id}>
            <div className="section-heading">
              <button className="row-title" onClick={()=>openRun(item.id)}><strong>{item.title}</strong><small>{agents[stage.agent].name} · Stage {item.cursor+1} of {item.stages.length}</small></button>
              <Status>{item.status}</Status>
            </div>
            <p>Review this agent's output and choose a decision below.</p>
            {stage.result && <pre>{stage.result.body}</pre>}
            {reviewControls(item, stage)}
          </article>;
        }) : <div className="empty"><ClipboardCheck size={28}/><p>No pending approvals.</p></div>}</section>}
        {page==='Execution History' && <section className="panel">{runList(runs)}</section>}
        {page==='Reports' && <section className="panel">{runList(runs,true)}</section>}
        {page==='Settings' && <section className="panel settings"><h2>AI configuration</h2><dl><dt>Provider mode</dt><dd>{config?.mode}</dd><dt>Model</dt><dd>{config?.model || 'Deterministic demonstration'}</dd><dt>Access</dt><dd>{config?.role} · {config?.auth}</dd><dt>Theme</dt><dd>{light?'Light':'Dark'}</dd></dl><p>Configure the provider and model through the server environment.</p>{config?.source_available && <p><a className="text-button" href="/api/source"><ArrowDownToLine size={15}/> Download source project</a></p>}<button className="secondary" onClick={()=>setLight(!light)}>Switch theme</button>{config?.auth==='token' && <button className="secondary" onClick={async ()=>{await request('/logout',{});setLogin(true);setRuns([]);}}>Sign out</button>}</section>}
        <div className="page-footer"><span>AIOLUTION · Intelligent Supervisor &amp; 8 Agentic AI Platform</span><span><CircleHelp size={14}/> Supervisor console</span></div>
      </div>
    </main>
    {modal && <div className="backdrop" onClick={closeModal}><section className="panel dialog" role="dialog" aria-modal="true" aria-label={modal==='new'?'New workflow':'Agent details'} onClick={e=>e.stopPropagation()}>
      <button className="icon-button close" aria-label="Close dialog" onClick={closeModal}><X size={20}/></button>
      {modal==='new' ? <form onSubmit={e=>{e.preventDefault();mutate('/workflows',{title,task,scope,...(scope==='single'?{agent:singleAgent}:{})});}}>
        <h2>New workflow</h2><label>Workflow title<input required autoFocus maxLength={120} value={title} onChange={e=>setTitle(e.target.value)} placeholder="Checkout incident investigation"/></label>
        <label>Task and evidence<textarea required maxLength={12000} rows={6} value={task} onChange={e=>setTask(e.target.value)} placeholder="Describe the task and paste relevant application logs"/></label>
        <label>Workflow scope<select value={scope} onChange={e=>setScope(e.target.value)}><option value="full">Full lifecycle · 8 agents</option><option value="single">Single agent</option><option value="diagnostics">Incident diagnostics</option><option value="release">Release readiness</option><option value="report">Documentation and reporting</option></select></label>
        {scope==='single' && <label>Select agent<select value={singleAgent} onChange={e=>setSingleAgent(Number(e.target.value))}>{agents.map((a,i)=><option key={i} value={i}>{a.name}</option>)}</select></label>}
        {error && <p className="error" role="alert">{error}</p>}<button className="primary" disabled={busy}>Submit workflow <ArrowRight size={16}/></button></form> : <>
        <div className="eyebrow">AGENT {String(agent+1).padStart(2,'0')}</div><h2>{agents[agent].name}</h2><p>{agents[agent].scope || agents[agent].category}</p>
        <Status>{agentStage?.status || 'Idle'}</Status>
        {agentRun && <p>{agentRun.title}</p>}
        {agentStage?.result && <pre>{agentStage.result.body}</pre>}
        {reviewControls(agentRun, agentStage)}
        {notice && <p className="review-notice" role="status">{notice}</p>}
        {error && <p className="error" role="alert">{error}</p>}
      </>}
    </section></div>}
  </div>;
}

createRoot(document.getElementById('root')).render(<App/>);

