import React, { useEffect, useState } from 'react';
import type { ProviderGateway, ProviderSettings } from './provider-gateway.ts';

type Status=ReturnType<ProviderGateway['status']>;
async function request<T>(url:string,method='GET',body?:unknown):Promise<T>{
  const response=await fetch(url,{method,...(body===undefined?{}:{headers:{'Content-Type':'application/json'},body:JSON.stringify(body)})});
  const data=await response.json();
  if(!response.ok)throw new Error(data.error||'Provider request failed');
  return data as T;
}
const time=(value:number)=>value?new Date(value).toLocaleString():'Never';
export function ProviderWorkspace({onChanged}:{onChanged:()=>void}){
  const [items,setItems]=useState<Status[]>([]);
  const [selectedId,setSelectedId]=useState('met');
  useEffect(()=>{void request<{items:Status[]}>('/api/providers').then(data=>{setItems(data.items);if(data.items.length&&!data.items.some(p=>p.policy.id==='met'))setSelectedId(data.items[0].policy.id);}).catch(()=>{});},[]);
  return <section><div className="toolbar"><label>Provider <select value={selectedId} onChange={e=>setSelectedId(e.target.value)}>{items.map(p=><option key={p.policy.id} value={p.policy.id}>{p.policy.name}</option>)}</select></label></div><ProviderPanel key={selectedId} providerId={selectedId} onChanged={onChanged}/></section>;
}
function ProviderPanel({providerId,onChanged}:{providerId:string;onChanged:()=>void}){
  const base='/api/providers/'+encodeURIComponent(providerId);
  const [status,setStatus]=useState<Status|null>(null);
  const [settings,setSettings]=useState<ProviderSettings|null>(null);
  const [email,setEmail]=useState('');
  const [cacheLimit,setCacheLimit]=useState(512);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const [notice,setNotice]=useState('');
  function accept(value:Status,reset=true){setStatus(value);if(reset){setSettings(value.settings);setCacheLimit(value.cache.limitMiB);}}
  async function refresh(reset=false){const data=await request<{items:Status[]}>('/api/providers');const item=data.items.find(p=>p.policy.id===providerId);if(!item)throw new Error('Unknown provider');accept(item,reset);}
  useEffect(()=>{void refresh(true).catch(e=>setError(String(e.message)));},[]);
  async function run(work:()=>Promise<void>){
    if(busy)return;setBusy(true);setError('');setNotice('');
    try{await work();}catch(e){setError(e instanceof Error?e.message:String(e));try{await refresh();}catch{/* Keep original error. */}}finally{setBusy(false);}
  }
  function change<K extends keyof ProviderSettings>(key:K,value:ProviderSettings[K]){setSettings(old=>old?{...old,[key]:value}:old);}
  const dirty=JSON.stringify(settings)!==JSON.stringify(status?.settings);
  return <section className="providers-workspace">
    <div className="section-head"><div><h2>Artwork providers</h2><p className="muted">Choose sources and control the requests this installation makes.</p></div><button disabled={busy} onClick={()=>void run(()=>refresh())}>Refresh usage</button></div>
    {error&&<p className="message error" role="alert">{error}</p>}{notice&&<p className="message" role="status">{notice}</p>}
    {status&&settings?<div className="provider-card">
      <div className="section-head"><div><span className="eyebrow">MUSEUM · OPEN ACCESS</span><h2>{status.policy.name}</h2><p className="muted">{status.policy.rights} · No registration or API key required</p></div><span className="tag">{!status.settings.enabled?'Disabled':status.blocked?'Paused (HTTP 403)':status.cooldownUntil>Date.now()?'Cooling down':status.lastSuccess?'Enabled · connected previously':'Enabled · not tested'}</span></div>
      {status.policy.contactRequired&&<form className="provider-fields" onSubmit={e=>{e.preventDefault();void run(async()=>{accept(await request<Status>(base+'/contact','PUT',{email}),false);setEmail('');onChanged();setNotice('Contact saved.');});}}>
        <label>Contact email <input type="email" required maxLength={254} value={email} onChange={e=>setEmail(e.target.value)} disabled={busy} placeholder={status.configured?'Configured — enter a replacement':'Enter contact email'}/></label>
        <p className="muted">Chicago requests a project name and contact email in its API headers. Stored locally and sent only to Chicago's metadata API; no account required.</p>
        <div className="toolbar"><button disabled={busy||!email.trim()}>Save contact</button>{status.configured&&!status.settings.enabled&&<button type="button" disabled={busy} onClick={()=>void run(async()=>{accept(await request<Status>(base+'/contact','PUT',{email:''}),false);setEmail('');onChanged();setNotice('Contact removed.');})}>Remove contact</button>}</div>
      </form>}
      <form onSubmit={e=>{e.preventDefault();void run(async()=>{accept(await request<Status>(base,'PUT',settings));onChanged();setNotice('Provider settings saved.');});}}>
        <fieldset disabled={busy} className="provider-fields">
          <label className="checkbox"><input type="checkbox" checked={settings.enabled} onChange={e=>change('enabled',e.target.checked)}/> Enable {status.policy.name}</label>
          <p className="muted">Disabling discovery does not remove previously imported artwork.</p>
          <div className="provider-policy"><h3>Published usage policy</h3><p>{status.policy.publishedLimit}</p><p className="muted">Application limits apply across all metadata and image requests. Image delivery has an additional conservative budget, not a published upstream quota. Policy reviewed {status.policy.reviewed}.</p><div className="toolbar"><a href={status.policy.documentation} target="_blank" rel="noreferrer">API documentation &amp; limits ↗</a><a href={status.policy.terms} target="_blank" rel="noreferrer">Terms and rights policy ↗</a></div></div>
          <h3>Request budgets</h3>
          <div className="provider-budget">
            <label>All requests / minute<input type="number" min={1} max={status.policy.ceilings.perMinute} required value={settings.perMinute} onChange={e=>change('perMinute',Number(e.target.value))}/><small>App ceiling: {status.policy.ceilings.perMinute}</small></label>
            <label>All requests / rolling 24h<input type="number" min={1} max={status.policy.ceilings.perDay} required value={settings.perDay} onChange={e=>change('perDay',Number(e.target.value))}/><small>App ceiling: {status.policy.ceilings.perDay}</small></label>
            <label>Image requests / minute<input type="number" min={1} max={status.policy.ceilings.imagesPerMinute} required value={settings.imagesPerMinute} onChange={e=>change('imagesPerMinute',Number(e.target.value))}/><small>App ceiling: {status.policy.ceilings.imagesPerMinute}</small></label>
          </div>
          <p className="muted">One upstream request at a time, at least {status.policy.minIntervalMs} ms between requests and {status.policy.imageIntervalMs/1000} seconds between images. All network requests count, including failed requests.</p>
          <div className="toolbar"><button className="primary" disabled={!dirty||busy||(settings.enabled&&!status.configured)}>Save provider settings</button><button type="button" disabled={busy||dirty||!status.settings.enabled||status.blocked||status.cooldownUntil>Date.now()} onClick={()=>void run(async()=>{accept(await request<Status>(base+'/test','POST'));setNotice('Connection test succeeded.');})}>Test connection</button>{status.blocked&&<button type="button" disabled={busy||dirty} onClick={()=>{if(window.confirm('Resume only after reviewing the provider access issue. Continue?'))void run(async()=>{accept(await request<Status>(base+'/resume','POST'));setNotice('Access pause cleared.');});}}>Resume access</button>}</div>
        </fieldset>
      </form>
      <div className="section-head"><h3>Persistent cache</h3><small>Separate from saved artwork</small></div>
      <form className="provider-fields" onSubmit={e=>{e.preventDefault();void run(async()=>{const next=await request<Status>(base+'/cache','PUT',{limitMiB:cacheLimit});accept(next,false);setCacheLimit(next.cache.limitMiB);setNotice('Cache limit saved.');});}}>
        <label>Cache capacity (MiB)<input type="number" min={0} max={2048} required value={cacheLimit} onChange={e=>setCacheLimit(Number(e.target.value))} disabled={busy}/></label>
        <p className="muted">{(status.cache.bytes/1048576).toFixed(2)} MiB of {status.cache.limitMiB} MiB used · {status.cache.entries} unexpired responses. Set zero to disable persistent storage. Older entries are evicted automatically.</p>
        <div className="toolbar"><button className="primary" disabled={busy||cacheLimit===status.cache.limitMiB}>Save cache limit</button><button type="button" disabled={busy} onClick={()=>{if(window.confirm('Clear cached discovery responses? Saved artwork, prepared versions and collections are not affected.'))void run(async()=>{accept(await request<Status>(base+'/cache','DELETE'),false);setNotice('Discovery cache cleared.');});}}>Clear discovery cache</button></div>
      </form>
      <div className="section-head"><h3>Local usage</h3><small>Refresh to see current totals</small></div>
      <div className="stats"><div><strong>{status.usage.minute} / {status.settings.perMinute}</strong>Last minute</div><div><strong>{status.usage.daily} / {status.settings.perDay}</strong>Last 24 hours</div><div><strong>{status.usage.imagesMinute} / {status.settings.imagesPerMinute}</strong>Images / minute</div></div>
      <div className="provider-facts"><p>Original download attempts: {status.usage.downloads}</p><p>Image bytes received: {(status.usage.imageBytes/1048576).toFixed(2)} MiB (24h)</p><p>Cache hits: {status.cacheHits} · {status.cacheEntries} cached responses (persistent)</p><p>Queued / running: {status.queued}</p><p>Last successful upstream response: {time(status.lastSuccess)}</p>{status.cooldownUntil>Date.now()&&<p>Cooldown until {time(status.cooldownUntil)}</p>}</div>
      <p className="muted">Usage represents this server only, not remaining quota at the museum. Searches expire after at most 15 minutes, object metadata after 24 hours and previews after 7 days. Upstream cache directives can shorten these periods. Cache hit counts reset on restart; saved cache entries and usage budgets persist. New original downloads require fresh rights verification.</p>
    </div>:<p className="muted">Loading provider settings…</p>}
  </section>;
}
