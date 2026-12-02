import React, { useEffect, useState } from 'react';
import type { CatalogArtwork } from './catalog.ts';
import type { CollectionDetail, CollectionSummary } from './collections.ts';
import type { Derivative } from './preparation.ts';

async function request<T>(path: string, method='GET', body?: unknown): Promise<T> {
  const response=await fetch(path,{method, ...(body===undefined?{}:{headers:{'Content-Type':'application/json'},body:JSON.stringify(body)})});
  const data=await response.json();
  if(!response.ok)throw new Error(data.error||'Request failed');
  return data as T;
}
export function CollectionWorkspace({artwork,onPrepare}: {artwork: CatalogArtwork[]; onPrepare:(item:CatalogArtwork)=>void}) {
  const [groups,setGroups]=useState<CollectionSummary[]>([]);
  const [selected,setSelected]=useState<CollectionDetail|null>(null);
  const [membership,setMembership]=useState<string[]>([]);
  const [assets,setAssets]=useState<Derivative[]>([]);
  const [name,setName]=useState('');
  const [description,setDescription]=useState('');
  const [query,setQuery]=useState('');
  const [mode,setMode]=useState<'all'|'members'|'ready'>('all');
  const [busy,setBusy]=useState(true);
  const [error,setError]=useState('');
  const [notice,setNotice]=useState('');
  const refresh=async()=>setGroups((await request<{items:CollectionSummary[]}>('/api/collections')).items);
  useEffect(()=>{
    let active=true;
    request<{items:CollectionSummary[]}>('/api/collections').then(data=>{if(active)setGroups(data.items);})
      .catch(e=>{if(active)setError(String(e.message));}).finally(()=>{if(active)setBusy(false);});
    return()=>{active=false;};
  },[]);
  const originalIds=selected?.members.map(m=>m.artworkId)??[];
  const memberSet=new Set(membership);
  const initialSet=new Set(originalIds);
  const adds=membership.filter(id=>!initialSet.has(id));
  const removes=originalIds.filter(id=>!memberSet.has(id));
  const dirty=adds.length>0||removes.length>0;
  const metadataDirty=!!selected&&(name.trim()!==selected.name||description.trim()!==selected.description);
  const canLeave=()=>!(dirty||metadataDirty)||window.confirm('Discard unsaved collection changes?');
  async function run(work:()=>Promise<void>) {
    if(busy)return;
    setBusy(true);setError('');setNotice('');
    try{await work();}catch(e){setError(e instanceof Error?e.message:String(e));}finally{setBusy(false);}
  }
  function setDetail(detail:CollectionDetail) {
    setSelected(detail);setName(detail.name);setDescription(detail.description);setMembership(detail.members.map(m=>m.artworkId));
  }
  async function load(id:string) {
    const [detail,approved]=await Promise.all([
      request<CollectionDetail>('/api/collections/'+id),
      request<{items:Derivative[]}>('/api/collections/'+id+'/assets')
    ]);
    setDetail(detail);setAssets(approved.items);
  }
  function open(id:string){if(canLeave())void run(()=>load(id));}
  function startNew(){if(!canLeave())return;setSelected(null);setName('');setDescription('');setMembership([]);setAssets([]);setError('');setNotice('');}
  function saveMetadata(){
    void run(async()=>{
      const detail=await request<CollectionDetail>(selected?'/api/collections/'+selected.id:'/api/collections',selected?'PUT':'POST',{name,description});
      if(selected){setSelected(detail);setName(detail.name);setDescription(detail.description);}
      else{setDetail(detail);setAssets([]);}
      await refresh();setNotice('Collection saved.');
    });
  }
  function saveMembers(){
    if(!selected||!dirty)return;
    void run(async()=>{
      const detail=await request<CollectionDetail>('/api/collections/'+selected.id+'/members','POST',{add:adds,remove:removes});
      setSelected(detail);setMembership(detail.members.map(m=>m.artworkId));
      setAssets((await request<{items:Derivative[]}>('/api/collections/'+selected.id+'/assets')).items);
      await refresh();setNotice('Membership saved.');
    });
  }
  function removeGroup(){
    if(!selected||!window.confirm('Delete this collection? All artwork and prepared versions will remain in your library.'))return;
    void run(async()=>{
      await request('/api/collections/'+selected.id,'DELETE');setSelected(null);setName('');setDescription('');setMembership([]);setAssets([]);await refresh();setNotice('Collection deleted. Artwork retained.');
    });
  }
  const readyById=new Map(selected?.members.map(m=>[m.artworkId,m.approvedCount])??[]);
  const visible=artwork.filter(a=>(a.title+' '+a.artist).toLowerCase().includes(query.toLowerCase())&&(mode==='all'||memberSet.has(a.id))&&(mode!=='ready'||(readyById.get(a.id)??0)>0));
  function toggle(id:string,checked:boolean){setMembership(old=>checked?[...new Set([...old,id])]:old.filter(v=>v!==id));}
  function toggleVisible(checked:boolean){setMembership(old=>{const next=new Set(old);for(const a of visible)if(checked)next.add(a.id);else next.delete(a.id);return [...next];});}
  return <section className="collections-workspace">
    {error&&<p className="message error" role="alert">{error}</p>}
    {notice&&<p className="message" role="status">{notice}</p>}
    <div className="collection-layout">
      <div className="collection-sidebar"><div className="section-head"><h3>Collections</h3><button type="button" disabled={busy} onClick={startNew}>＋ New</button></div>
      {!groups.length&&<p className="muted">Create your first collection, such as Winter or Landscapes.</p>}
      {groups.map(g=><button key={g.id} className={'collection-choice '+(selected?.id===g.id?'active':'')} disabled={busy} onClick={()=>open(g.id)}><strong>{g.name}</strong><small>{g.artworkCount} artwork · {g.readyCount} ready</small></button>)}</div>
      <div className="collection-content">
        <form className="collection-editor" onSubmit={e=>{e.preventDefault();saveMetadata();}}>
          <h2>{selected?'Edit collection':'Create collection'}</h2>
          <label>Name<input required maxLength={100} value={name} onChange={e=>setName(e.target.value)} disabled={busy} placeholder="e.g. Winter landscapes"/></label>
          <label>Description (optional)<textarea maxLength={1000} value={description} onChange={e=>setDescription(e.target.value)} disabled={busy} placeholder="A theme, season or display collection"/></label>
          <div className="toolbar"><button className="primary" disabled={busy||!name.trim()||(!!selected&&!metadataDirty)}>{selected?'Save details':'Create collection'}</button>{selected&&<button type="button" disabled={busy} onClick={removeGroup}>Delete collection</button>}</div>
        </form>
        {selected&&<>
          <div className="stats"><div><strong>{selected.artworkCount}</strong>Members</div><div><strong>{selected.readyCount}</strong>Ready artwork</div><div><strong>{assets.length}</strong>Approved versions</div></div>
          <div className="section-head"><div><h2>Artwork membership</h2><p className="muted">Artwork may belong to more than one collection. Prepare and approve a version before it becomes ready for a rotation.</p></div></div>
          <div className="toolbar"><input aria-label="Find artwork" placeholder="Find artwork" value={query} onChange={e=>setQuery(e.target.value)}/><select aria-label="Membership filter" value={mode} onChange={e=>setMode(e.target.value as typeof mode)}><option value="all">All library artwork</option><option value="members">Members only</option><option value="ready">Ready members</option></select></div>
          <div className="toolbar"><button disabled={busy||!visible.length} onClick={()=>toggleVisible(true)}>Select visible</button><button disabled={busy||!visible.length} onClick={()=>toggleVisible(false)}>Deselect visible</button><span className="muted">{membership.length} selected · {adds.length} to add · {removes.length} to remove</span></div>
          <div className="collection-artwork">{visible.map(a=><article key={a.id} className={'collection-item '+(memberSet.has(a.id)?'chosen':'')}><label><input type="checkbox" checked={memberSet.has(a.id)} disabled={busy} onChange={e=>toggle(a.id,e.target.checked)}/><img loading="lazy" src={'/api/artwork/'+a.id+'/original'} alt=""/><span><strong>{a.title}</strong><small>{a.artist||'Unknown artist'} · {a.width} × {a.height}</small>{initialSet.has(a.id)&&<small>{(readyById.get(a.id)??0)>0?(readyById.get(a.id)+' approved version(s)'):'Needs preparation'}</small>}</span></label><button disabled={busy} onClick={()=>{if(canLeave())onPrepare(a);}}>Prepare</button></article>)}</div>
          {!visible.length&&<p className="muted">No matching artwork.</p>}
          <div className="collection-save"><button className="primary" disabled={busy||!dirty} onClick={saveMembers}>Save membership</button><button disabled={busy||!dirty} onClick={()=>setMembership(originalIds)}>Discard changes</button></div>
          <div className="section-head"><h2>Approved display versions</h2></div>
          <p className="muted">These versions are available for local download. Unapproved drafts are excluded. Multiple resolutions of the same artwork remain separate assets.</p>
          {assets.length?<div className="version-list">{assets.map(d=><div className="collection-asset" key={d.id}><img loading="lazy" src={'/api/derivatives/'+d.id+'/preview'} alt=""/><strong>{artwork.find(a=>a.id===d.artworkId)?.title||'Artwork'}</strong><small>{d.width} × {d.height}</small><a href={'/api/derivatives/'+d.id+'/download'}>Download JPEG</a></div>)}</div>:<p className="muted">No approved versions in this collection yet.</p>}
        </>}
      </div>
    </div>
  </section>;
}
