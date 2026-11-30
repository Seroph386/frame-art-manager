import React,{useEffect,useState} from 'react';
import type {BackupSummary} from './backup.ts';

type Conflict={id:string;kind:string;label:string;current:string;backup:string};
type Plan={planId:string;conflicts:Conflict[];counts:{originals:number;derivatives:number;collections:number;newOriginals:number;newDerivatives:number;newCollections:number}};
type Choice='current'|'backup'|'merge';
async function request<T>(url:string,init?:RequestInit):Promise<T>{
  const res=await fetch(url,init);const data=await res.json();
  if(!res.ok)throw new Error(data.error||'Backup operation failed');
  return data as T;
}
const post={method:'POST'};
function describeConflict(kind:string,value:string){
  const v=JSON.parse(value);
  switch(kind){
    case 'Artwork':return [v.title,v.artist||'Unknown artist',v.source+' · '+v.license];
    case 'Prepared version':return [v.approved?'Approved':'Draft',v.details.width+' × '+v.details.height,v.details.recipe.fit+' · '+v.details.createdAt];
    case 'Collection':return [v.name,v.description||'No description',v.members.length+' artwork members'];
    case 'Collection name':return [v.name,v.action];
    case 'Provider':return [v.enabled?'Enabled':'Disabled',v.per_minute+'/min · '+v.per_day+'/day · '+v.images_per_minute+' images/min',v.cache+' MiB cache',v.contact?'Contact: '+v.contact:'No contact'];
    case 'Provenance':return [v.provider_id+' · '+v.object_id,v.license,v.source_url];
    case 'Access token':return [v.name,v.revokedAt?'Revoked':'Active (revocation always wins)'];
    default:return [value];
  }
}
export function BackupWorkspace({onRestored}:{onRestored:()=>void}){
  const [items,setItems]=useState<BackupSummary[]|null>(null);
  const [busy,setBusy]=useState('');
  const [error,setError]=useState('');
  const [notice,setNotice]=useState('');
  const [file,setFile]=useState<File|null>(null);
  const [review,setReview]=useState<{id:string;plan:Plan}|null>(null);
  const [choices,setChoices]=useState<Record<string,Choice>>({});
  const [restoreTokens,setRestoreTokens]=useState(false);
  const refresh=async()=>setItems((await request<{items:BackupSummary[]}>('/api/backups')).items);
  useEffect(()=>{void refresh().catch(e=>setError(String(e.message)));},[]);
  async function run(label:string,work:()=>Promise<void>){
    if(busy)return;
    setBusy(label);setError('');setNotice('');
    try{await work();}catch(e){setError(e instanceof Error?e.message:String(e));}finally{setBusy('');}
  }
  function preview(id:string){
    void run('Checking backup and comparing library…',async()=>{
      setReview(null);setChoices({});setRestoreTokens(false);
      const plan=await request<Plan>('/api/backups/'+id+'/preview',post);
      setReview({id,plan});
    });
  }
  function apply(){
    if(!review||review.plan.conflicts.some(c=>!choices[c.id]))return;
    if(!window.confirm('Restore into the current library using the selected collision decisions? A recovery backup of the current library will be created first.'))return;
    void run('Creating recovery backup and restoring…',async()=>{
      const result=await request<{recoveryBackup:string}>('/api/backups/'+review.id+'/restore',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({planId:review.plan.planId,choices,restoreTokens})});
      setReview(null);setChoices({});setNotice('Restore completed. Recovery backup: '+result.recoveryBackup);onRestored();await refresh();
    });
  }
  return <details className="provider-list-item asset-access">
    <summary><span className="provider-summary-name"><strong>Backup and restore</strong><small>Save, transfer and recover your artwork library</small></span><span className="provider-summary-chevron" aria-hidden="true">⌄</span></summary>
    <div className="provider-card backup-workspace">
      <p>Back up originals, prepared versions, collections, approval state and local configuration. Cached museum responses are excluded. Backups contain private artwork and configuration; store them securely and download a copy to another drive.</p>
      {busy&&<p role="status" className="message">{busy}</p>}
      {error&&<p role="alert" className="message error">{error}</p>}
      {notice&&<p role="status" className="message">{notice}</p>}
      <div className="toolbar"><button className="primary" disabled={!!busy} onClick={()=>void run('Creating verified backup…',async()=>{await request('/api/backups',post);await refresh();setNotice('Backup created. Download a copy for safekeeping.');})}>Create backup</button><button disabled={!!busy} onClick={()=>void run('Refreshing backups…',refresh)}>Refresh backups</button></div>
      <form className="provider-fields" onSubmit={e=>{e.preventDefault();if(!file)return;const form=e.currentTarget;void run('Uploading and verifying backup…',async()=>{await request<BackupSummary>('/api/backups/upload',{method:'POST',headers:{'Content-Type':'application/x-frame-art-backup'},body:file});setFile(null);form.reset();await refresh();setNotice('Backup imported. Select Review restore to compare it with this library.');setReview(null);});}}>
        <label>Import a backup file<input type="file" accept=".fam-backup,application/x-frame-art-backup" disabled={!!busy} onChange={e=>setFile(e.target.files?.[0]??null)}/></label>
        <button disabled={!!busy||!file}>Upload and verify</button>
      </form>
      <h3>Available backups</h3>
      {items===null?<p className="muted">Backup list unavailable.</p>:<div className="asset-token-list">{items.map(item=><div key={item.id} className="backup-row"><div><strong>{new Date(item.createdAt).toLocaleString()}</strong><small>{item.originals} originals · {item.derivatives} prepared versions · {(item.bytes/1048576).toFixed(1)} MiB</small><small>{item.id}</small></div><div className="toolbar"><a className="download-link" aria-disabled={!!busy} onClick={e=>{if(busy)e.preventDefault();}} href={'/api/backups/'+item.id+'/download'} download>Download</a><button disabled={!!busy} onClick={()=>void run('Verifying backup…',async()=>{await request('/api/backups/'+item.id+'/verify',post);setNotice('Backup checksums and catalog verified.');})}>Verify</button><button disabled={!!busy} onClick={()=>preview(item.id)}>Review restore</button></div></div>)}{!items.length&&<p className="muted">No backups created yet.</p>}</div>}
      {review&&<section className="provider-policy"><h3>Review restore</h3><p>{review.plan.counts.newOriginals} new originals · {review.plan.counts.newDerivatives} new prepared versions · {review.plan.counts.newCollections} new collections.</p><p className="muted">Items found only in the current library are retained. Identical files are reused. Each collision requires a decision. For the same collection ID, you may also combine memberships while keeping current metadata. Different collection IDs sharing a name are both preserved; the other is renamed.</p>
        {review.plan.conflicts.length>0?<><div className="toolbar"><button disabled={!!busy} onClick={()=>setChoices(Object.fromEntries(review.plan.conflicts.map(c=>[c.id,'current'])))}>Keep current for all</button><button disabled={!!busy} onClick={()=>setChoices(Object.fromEntries(review.plan.conflicts.map(c=>[c.id,'backup'])))}>Use backup for all</button><small>{Object.keys(choices).length} of {review.plan.conflicts.length} resolved</small></div>
        <div className="restore-conflicts">{review.plan.conflicts.map(c=><fieldset key={c.id} className="provider-fields" disabled={!!busy}><legend>{c.kind} · {c.label}</legend><div className="restore-options">{(['current','backup'] as const).map(choice=><label key={choice} className="restore-option"><span><input type="radio" name={c.id} checked={choices[c.id]===choice} onChange={()=>setChoices(old=>({...old,[c.id]:choice}))}/> {choice==='current'?'Keep current':'Use backup'}</span>{describeConflict(c.kind,c[choice]).map((line,i)=><small key={i}>{line}</small>)}<details><summary>Details</summary><pre>{JSON.stringify(JSON.parse(c[choice]),null,2)}</pre></details></label>)}</div>{c.kind==='Collection'&&<label className="restore-option"><span><input type="radio" name={c.id} checked={choices[c.id]==='merge'} onChange={()=>setChoices(old=>({...old,[c.id]:'merge'}))}/> Merge memberships</span><small>Keep current name and description; include every artwork from both versions of this collection.</small></label>}</fieldset>)}</div></>:<p>No collisions found. Existing items will be retained.</p>}
        <label className="checkbox"><input type="checkbox" checked={restoreTokens} disabled={!!busy} onChange={e=>setRestoreTokens(e.target.checked)}/> Restore access tokens not already present in this library</label><small>Revoked tokens stay revoked even if the backup contains an active copy. Enabling this option may reactivate credentials missing from the current library.</small>
        <div className="toolbar"><button className="primary" disabled={!!busy||review.plan.conflicts.some(c=>!choices[c.id])} onClick={apply}>Restore library</button><button disabled={!!busy} onClick={()=>setReview(null)}>Cancel</button></div>
      </section>}
    </div>
  </details>;
}
