import React,{useEffect,useState} from 'react';
import type {AssetTokenSummary} from './asset-tokens.ts';

async function request<T>(path:string,init?:RequestInit):Promise<T>{
  const response=await fetch(path,init);
  const data=await response.json();
  if(!response.ok)throw new Error(data.error||'Token request failed');
  return data as T;
}
export function AssetAccessWorkspace(){
  const [items,setItems]=useState<AssetTokenSummary[]|null>(null);
  const [name,setName]=useState('');
  const [secret,setSecret]=useState('');
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const [notice,setNotice]=useState('');
  const refresh=async()=>setItems((await request<{items:AssetTokenSummary[]}>('/api/asset-tokens')).items);
  useEffect(()=>{void refresh().catch(e=>setError(String(e.message)));},[]);
  async function run(work:()=>Promise<void>){
    if(busy)return;setBusy(true);setError('');setNotice('');
    try{await work();}catch(e){setError(e instanceof Error?e.message:String(e));}finally{setBusy(false);}
  }
  return <details className="provider-list-item asset-access">
    <summary><span className="provider-summary-name"><strong>External artwork access</strong><small>Read-only credentials for display clients and integrations</small></span><span className="provider-summary-chevron" aria-hidden="true">⌄</span></summary>
    <div className="provider-card">
      <p>Access tokens allow retrieval of all approved artwork and ready collections, including approved personal imports. They cannot change the library or access originals and drafts. Create tokens only for trusted consumers.</p>
      <p className="muted">The separate asset service is disabled unless FRAME_ART_ASSET_PORT is set at startup. Use an HTTPS reverse proxy for remote access. Keep administration restricted to trusted private-network clients.</p>
      {error&&<p className="message error" role="alert">{error}</p>}{notice&&<p className="message" role="status">{notice}</p>}
      {secret&&<div className="provider-policy"><strong>Copy this token now. It cannot be displayed again.</strong><input aria-label="New access token" readOnly value={secret} onFocus={e=>e.target.select()}/><div className="toolbar"><button onClick={()=>void navigator.clipboard.writeText(secret).then(()=>setNotice('Token copied.')).catch(()=>setError('Clipboard unavailable; select and copy the token manually.'))}>Copy token</button><button onClick={()=>setSecret('')}>Hide token</button></div></div>}
      <form className="provider-fields" onSubmit={e=>{e.preventDefault();if(secret)return;void run(async()=>{const created=await request<AssetTokenSummary&{token:string}>('/api/asset-tokens',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({name})});setSecret(created.token);setName('');await refresh();});}}>
        <label>Consumer name <input maxLength={100} required value={name} onChange={e=>setName(e.target.value)} placeholder="e.g. Display controller" disabled={busy||!!secret}/></label>
        <div className="toolbar"><button className="primary" disabled={busy||!!secret||!name.trim()}>Create read-only token</button><button type="button" disabled={busy} onClick={()=>void run(refresh)}>Refresh tokens</button></div>
      </form>
      {items===null?<p className="muted">Token list unavailable.</p>:<div className="asset-token-list">{items.map(item=><div key={item.id} className="asset-token-row"><span><strong>{item.name}</strong><small>{item.revokedAt?'Revoked':'Active'} · Created {new Date(item.createdAt).toLocaleDateString()}</small></span>{!item.revokedAt&&<button disabled={busy} onClick={()=>{if(window.confirm('Revoke this token? Its consumer will immediately lose access.'))void run(async()=>{await request('/api/asset-tokens/'+item.id,{method:'DELETE'});setSecret('');await refresh();setNotice('Token revoked.');});}}>Revoke</button>}</div>)}{!items.length&&<p className="muted">No access tokens created.</p>}</div>}
    </div>
  </details>;
}
