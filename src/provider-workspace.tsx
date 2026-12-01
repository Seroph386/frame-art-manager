import React, { useEffect, useRef, useState } from 'react';
import type { ProviderSettings } from './provider-gateway.ts';
import { providerStatusLabel, canTestProvider, providerTotals, type ProviderStatus as Status } from './provider-settings-view.ts';

async function request<T>(url:string,method='GET',body?:unknown):Promise<T>{
  const response=await fetch(url,{method,...(body===undefined?{}:{headers:{'Content-Type':'application/json'},body:JSON.stringify(body)})});
  const data=await response.json();
  if(!response.ok)throw new Error(data.error||'Provider request failed');
  return data as T;
}
const time=(value:number)=>value?new Date(value).toLocaleString():'Never';
const errorText=(e:unknown)=>e instanceof Error?e.message:String(e);
type Run=(work:()=>Promise<void>)=>Promise<void>;
export function ProviderWorkspace({onChanged}:{onChanged:()=>void}){
  const [items,setItems]=useState<Status[]|null>(null);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const lock=useRef(false);
  const refresh=async()=>{setItems((await request<{items:Status[]}>('/api/providers')).items);};
  const run:Run=async work=>{
    if(lock.current)return;
    lock.current=true;setBusy(true);
    try{await work();}finally{lock.current=false;setBusy(false);}
  };
  const refreshAll=()=>void run(async()=>{
    setError('');
    try{await refresh();}catch(e){setError(errorText(e));}
  });
  useEffect(()=>{refreshAll();},[]);
  const totals=providerTotals(items??[]);
  function update(next:Status){setItems(old=>old?.map(p=>p.policy.id===next.policy.id?next:p)??null);}
  return <section className="providers-workspace">
    <div className="section-head"><div><h2>Artwork providers</h2><p className="muted">Choose the museums available in Discover. All artwork stays in your local library.</p></div><button disabled={busy} onClick={refreshAll}>Refresh status</button></div>
    {error&&<p className="message error" role="alert">{error}</p>}
    {items===null?<p className="muted">{error?'Unable to load providers. Use Refresh status to retry.':'Loading providers…'}</p>:<>
      <div className="provider-overview"><span><strong>{totals.enabled} / {totals.total}</strong> sources enabled</span><span><strong>{(totals.cacheBytes/1048576).toFixed(1)} MiB</strong> cached of {totals.cacheLimitMiB} MiB combined capacity</span></div>
      <div className="provider-list">{items.map(status=><ProviderPanel key={status.policy.id} status={status} busy={busy} run={run} update={update} refresh={refresh} onChanged={onChanged}/>)}</div>
      {!items.length&&<p className="muted">No artwork providers registered.</p>}
    </>}
  </section>;
}
function ProviderPanel({status,busy,run,update,refresh,onChanged}:{status:Status;busy:boolean;run:Run;update:(next:Status)=>void;refresh:()=>Promise<void>;onChanged:()=>void}){
  const base='/api/providers/'+encodeURIComponent(status.policy.id);
  const [budgets,setBudgets]=useState(status.settings);
  const [email,setEmail]=useState('');
  const [apiKey,setApiKey]=useState('');
  const [cacheLimit,setCacheLimit]=useState(status.cache.limitMiB);
  const [error,setError]=useState('');
  const [notice,setNotice]=useState('');
  const {perMinute,perDay,imagesPerMinute}=status.settings;
  useEffect(()=>{setBudgets(old=>({...old,perMinute,perDay,imagesPerMinute}));},[perMinute,perDay,imagesPerMinute]);
  useEffect(()=>{setCacheLimit(status.cache.limitMiB);},[status.cache.limitMiB]);
  const dirty=budgets.perMinute!==perMinute||budgets.perDay!==perDay||budgets.imagesPerMinute!==imagesPerMinute;
  const label=providerStatusLabel(status);
  function action(work:()=>Promise<void>){
    void run(async()=>{
      setError('');setNotice('');
      try{await work();}catch(e){setError(errorText(e));try{await refresh();}catch{/* Preserve the original error. */}}
    });
  }
  function change<K extends 'perMinute'|'perDay'|'imagesPerMinute'>(key:K,value:ProviderSettings[K]){setBudgets(old=>({...old,[key]:value}));}
  async function setEnabled(){
    update(await request<Status>(base,'PUT',{...status.settings,enabled:!status.settings.enabled}));
    onChanged();setNotice(status.settings.enabled?'Provider disabled. Saved artwork is retained.':'Provider enabled.');
  }
  return <details className="provider-list-item">
    <summary><span className="provider-summary-name"><strong>{status.policy.name}</strong><small>{status.policy.rights}</small></span><span className="provider-summary-status">{label}</span><span className="provider-summary-chevron" aria-hidden="true">⌄</span></summary>
    <div className="provider-card">
      {error&&<p className="message error" role="alert">{error}</p>}{notice&&<p className="message" role="status">{notice}</p>}
      <div className="provider-basics">
        <p className="muted">{status.policy.keyRequired?'A free personal API key is required. Disabling a provider keeps all previously imported artwork.':'No registration or API key required. Disabling a provider keeps all previously imported artwork.'}</p>
        {status.policy.keyRequired&&<div className="provider-policy">
          <p>{status.configured?(status.credentialSource==='external'?'API key configured through external secret file.':'API key configured and stored locally.'):'API key not configured.'}</p>
          <a href="https://api.data.gov/signup/" target="_blank" rel="noreferrer">Request free API key ↗</a>
          {status.credentialSource!=='external'&&<form className="provider-fields" onSubmit={e=>{e.preventDefault();const key=apiKey;setApiKey('');action(async()=>{update(await request<Status>(base+'/credential','PUT',{key}));onChanged();setNotice('API key saved. Enable the provider and test its connection.');});}}>
            <label>Personal API key<input type="password" autoComplete="off" spellCheck={false} minLength={20} maxLength={128} required value={apiKey} onChange={e=>setApiKey(e.target.value)} disabled={busy||status.settings.enabled&&status.configured} placeholder={status.configured?'Enter replacement key':'Paste API key'}/></label>
            <div className="toolbar"><button disabled={busy||!apiKey.trim()||status.settings.enabled&&status.configured}>Save API key</button>{status.configured&&!status.settings.enabled&&<button type="button" disabled={busy} onClick={()=>{if(window.confirm('Remove this locally stored API key? Saved artwork is not affected.')){setApiKey('');action(async()=>{update(await request<Status>(base+'/credential','PUT',{key:''}));onChanged();setNotice('API key removed.');});}}}>Remove key</button>}</div>
          </form>}
          {status.configured&&status.settings.enabled&&status.credentialSource!=='external'&&<p className="muted">Disable the provider before replacing or removing its key.</p>}
          <p className="muted">Configure keys from localhost or an authenticated HTTPS administration session. The stored key is encrypted locally, never returned by the API, and excluded from portable backups.</p>
        </div>}
        {status.policy.contactRequired&&<form className="provider-fields provider-contact" onSubmit={e=>{e.preventDefault();action(async()=>{update(await request<Status>(base+'/contact','PUT',{email}));setEmail('');onChanged();setNotice('Contact saved.');});}}>
          <label>Contact email <input type="email" required maxLength={254} value={email} onChange={e=>setEmail(e.target.value)} disabled={busy} placeholder={status.configured?'Configured — enter a replacement':'Enter contact email'}/></label>
          <p className="muted">Chicago requests a project name and contact email in its API headers. Stored locally and sent only to Chicago's metadata API.</p>
          <div className="toolbar"><button disabled={busy||!email.trim()}>Save contact</button>{status.configured&&!status.settings.enabled&&<button type="button" disabled={busy} onClick={()=>action(async()=>{update(await request<Status>(base+'/contact','PUT',{email:''}));setEmail('');onChanged();setNotice('Contact removed.');})}>Remove contact</button>}</div>
        </form>}
        <div className="toolbar"><button className={status.settings.enabled?'':'primary'} disabled={busy||(!status.settings.enabled&&!status.configured)} onClick={()=>action(setEnabled)}>{status.settings.enabled?'Disable provider':'Enable provider'}</button><button disabled={busy||!canTestProvider(status)} onClick={()=>action(async()=>{update(await request<Status>(base+'/test','POST'));setNotice('Connection test succeeded.');})}>Test connection</button>{status.blocked&&<button disabled={busy} onClick={()=>{if(window.confirm('Resume only after reviewing the provider access issue. Continue?'))action(async()=>{update(await request<Status>(base+'/resume','POST'));setNotice('Access pause cleared.');});}}>Resume access</button>}</div>
        {status.cooldownUntil>Date.now()&&<p className="muted">Upstream cooldown until {time(status.cooldownUntil)}.</p>}
        <small>Last successful upstream response: {time(status.lastSuccess)}</small>
      </div>
      <details className="provider-advanced"><summary>Request limits {dirty&&<small>· Unsaved changes</small>}</summary>
        <form className="provider-fields" onSubmit={e=>{e.preventDefault();action(async()=>{update(await request<Status>(base,'PUT',{...budgets,enabled:status.settings.enabled}));setNotice('Request limits saved.');});}}>
          <fieldset disabled={busy} className="provider-fields">
            <div className="provider-budget">
              <label>All requests / minute<input type="number" min={1} max={status.policy.ceilings.perMinute} required value={budgets.perMinute} onChange={e=>change('perMinute',Number(e.target.value))}/><small>App ceiling: {status.policy.ceilings.perMinute}</small></label>
              <label>All requests / rolling 24h<input type="number" min={1} max={status.policy.ceilings.perDay} required value={budgets.perDay} onChange={e=>change('perDay',Number(e.target.value))}/><small>App ceiling: {status.policy.ceilings.perDay}</small></label>
              <label>Image requests / minute<input type="number" min={1} max={status.policy.ceilings.imagesPerMinute} required value={budgets.imagesPerMinute} onChange={e=>change('imagesPerMinute',Number(e.target.value))}/><small>App ceiling: {status.policy.ceilings.imagesPerMinute}</small></label>
            </div>
            <p className="muted">One upstream request at a time, at least {status.policy.minIntervalMs} ms between requests and {status.policy.imageIntervalMs/1000} seconds between images.{status.policy.metadataIntervalMs?' Metadata requests are spaced at least '+status.policy.metadataIntervalMs/1000+' seconds apart.':''} All network requests count, including failed requests.</p>
            <div className="toolbar"><button className="primary" disabled={!dirty}>Save request limits</button><button type="button" disabled={!dirty} onClick={()=>setBudgets(status.settings)}>Discard edits</button></div>
          </fieldset>
        </form>
      </details>
      <details className="provider-advanced"><summary>Cache storage <small>· {(status.cache.bytes/1048576).toFixed(1)} / {status.cache.limitMiB} MiB</small>{cacheLimit!==status.cache.limitMiB&&<small> · Unsaved changes</small>}</summary>
        <form className="provider-fields" onSubmit={e=>{e.preventDefault();action(async()=>{update(await request<Status>(base+'/cache','PUT',{limitMiB:cacheLimit}));setNotice('Cache limit saved.');});}}>
          <label>Cache capacity (MiB) <input type="number" min={0} max={2048} required value={cacheLimit} onChange={e=>setCacheLimit(Number(e.target.value))} disabled={busy}/></label>
          <p className="muted">{status.cache.entries} unexpired responses. Set zero to disable persistent storage. Older entries are evicted automatically. This is separate from saved artwork.</p>
          <div className="toolbar"><button className="primary" disabled={busy||cacheLimit===status.cache.limitMiB}>Save cache limit</button><button type="button" disabled={busy||cacheLimit===status.cache.limitMiB} onClick={()=>setCacheLimit(status.cache.limitMiB)}>Discard edits</button><button type="button" disabled={busy} onClick={()=>{if(window.confirm('Clear cached discovery responses? Saved artwork, prepared versions and collections are not affected.'))action(async()=>{update(await request<Status>(base+'/cache','DELETE'));setNotice('Discovery cache cleared.');});}}>Clear discovery cache</button></div>
        </form>
      </details>
      <details className="provider-advanced"><summary>Usage statistics</summary>
        <div className="stats"><div><strong>{status.usage.minute} / {perMinute}</strong>Last minute</div><div><strong>{status.usage.daily} / {perDay}</strong>Last 24 hours</div><div><strong>{status.usage.imagesMinute} / {imagesPerMinute}</strong>Images / minute</div></div>
        <div className="provider-facts"><p>Original download attempts: {status.usage.downloads}</p><p>Image bytes received: {(status.usage.imageBytes/1048576).toFixed(2)} MiB (24h)</p><p>Cache hits: {status.cacheHits} · {status.cacheEntries} cached responses (persistent)</p><p>Queued / running: {status.queued}</p></div>
        <p className="muted">Usage represents this server only, not remaining quota at the museum. Use Refresh status to update the totals. Cache hit counts reset on restart; saved cache entries and usage budgets persist.</p>
      </details>
      <details className="provider-advanced"><summary>API policy and rights</summary>
        <div className="provider-policy"><p>{status.policy.publishedLimit}</p><p className="muted">Application limits apply across metadata and image requests. Image delivery has an additional local budget, not a published upstream quota. Policy reviewed {status.policy.reviewed}.</p><div className="toolbar"><a href={status.policy.documentation} target="_blank" rel="noreferrer">API documentation &amp; limits ↗</a><a href={status.policy.terms} target="_blank" rel="noreferrer">Terms and rights policy ↗</a></div><p className="muted">Searches expire after at most 15 minutes, object metadata after 24 hours and previews after 7 days. Upstream directives can shorten these periods. New original downloads require fresh rights verification.</p></div>
      </details>
    </div>
  </details>;
}
