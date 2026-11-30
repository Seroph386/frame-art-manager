import React, { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { CatalogArtwork } from './catalog.ts';
import { interleaveResults, type SourcedArtwork as Artwork, type ProviderSearchResult, type MultiSearchResult, type SearchTarget } from './providers.ts';
import type { ProviderGateway } from './provider-gateway.ts';
import { Studio } from './studio.tsx';
import { CollectionWorkspace } from './collection-workspace.tsx';
import { ProviderWorkspace } from './provider-workspace.tsx';
import './ui.css';

type ProviderStatus = ReturnType<ProviderGateway['status']>;
type Catalog = { items: CatalogArtwork[]; savedMetIds: number[]; providerImports:{provider_id:string;object_id:string;artwork_id:string}[] };
type View = 'gallery' | 'discover' | 'import' | 'studio' | 'collections' | 'settings';
async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, init);
  const body = await response.json();
  if (!response.ok) throw new Error(body.error || 'Request failed');
  return body as T;
}
function App() {
  const [providers,setProviders]=useState<ProviderStatus[]|null>(null);
  const [chosenProviders,setChosenProviders]=useState<string[]|null>(null);
  const enabled=providers?.filter(p=>p.settings.enabled&&p.configured)??[];
  const selectedProviders=enabled.filter(p=>chosenProviders===null||chosenProviders.includes(p.policy.id));
  const hasProviders=providers===null?null:enabled.length>0;
  const providerName=(id:string)=>(providers??[]).find(p=>p.policy.id===id)?.policy.name??id;
  const refreshProviders=async()=>setProviders((await api<{items:ProviderStatus[]}>('/api/providers')).items);
  const [view, setView] = useState<View>('discover');
  const [catalog, setCatalog] = useState<Catalog>({ items: [], savedMetIds: [], providerImports:[] });
  const [query, setQuery] = useState('winter landscape');
  const [scope, setScope] = useState('paintings');
  const [active, setActive] = useState({ query: '', scope: 'paintings' });
  const [search, setSearch] = useState<ProviderSearchResult[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [filter, setFilter] = useState('');
  const [source, setSource] = useState('');
  const [selected, setSelected] = useState<CatalogArtwork | Artwork | null>(null);
  const [studio, setStudio] = useState<CatalogArtwork | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const refresh = async () => setCatalog(await api<Catalog>('/api/artwork'));
  useEffect(() => { void refresh().catch(e => setError(String(e.message))); void refreshProviders().catch(e=>setError(String(e.message))); }, []);
  async function execute(work: () => Promise<void>) {
    if (busy) return;
    setBusy(true); setError(''); setNotice('');
    try { await work(); } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  }
  function toggleProvider(id:string,checked:boolean){
    setChosenProviders(old=>{
      const next=new Set(old??enabled.map(p=>p.policy.id));
      if(checked)next.add(id);else next.delete(id);
      return [...next];
    });
    setSearch(null);setSelected(null);setError('');setNotice('');
  }
  async function searchTargets(term:string,department:string,targets:SearchTarget[]){
    return api<MultiSearchResult>('/api/discover/search',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({query:term,scope:department,targets})});
  }
  function browse(term:string,department=scope){
    if(!selectedProviders.length||!term.trim())return;
    void execute(async()=>{
      setSearch(null);setSelected(null);
      const result=await searchTargets(term,department,selectedProviders.map(p=>({providerId:p.policy.id,page:0})));
      setActive({query:term,scope:department});setSearch(result.results);
    });
  }
  function browsePage(providerId:string,page:number){
    if(!search)return;
    void execute(async()=>{
      setSelected(null);
      const result=await searchTargets(active.query,active.scope,[{providerId,page}]);
      setSearch(old=>old?.map(p=>p.providerId===providerId?result.results[0]:p)??null);
    });
  }
  const isSaved=(item:Artwork)=>catalog.providerImports.some(p=>p.provider_id===item.providerId&&p.object_id===String(item.objectId));
  const previewUrl=(item:Artwork)=>'/api/discover/'+item.objectId+'/preview?provider='+encodeURIComponent(item.providerId);
  function save(item:Artwork){
    void execute(async()=>{
      await api('/api/discover/'+item.objectId+'/save?provider='+encodeURIComponent(item.providerId),{method:'POST'});
      await refresh();setNotice('Saved original to your gallery.');
    });
  }
  function openStudio(item: CatalogArtwork) { setStudio(item); setSelected(null); setView('studio'); setError(''); setNotice(''); }
  function go(next: View) { setStudio(null); setView(next); setSelected(null); setError(''); setNotice(''); }
  const visible = catalog.items.filter(a => (!source || a.source === source || catalog.providerImports.some(p=>p.artwork_id===a.id&&p.provider_id===source)) && (a.title + ' ' + a.artist).toLowerCase().includes(filter.toLowerCase()));
  const displayTitle = view === 'settings' ? 'Settings' : view === 'collections' ? 'Collections' : view === 'gallery' ? 'Your gallery' : view === 'discover' ? 'Discover artwork' : view === 'studio' ? 'Prepare artwork' : 'Import artwork';
  return <div className="shell">
    <aside><div className="brand"><span className="mark">◇</span><div>Frame Art<small>MANAGER</small></div></div>
      <div className="nav-title">WORKSPACE</div>
      <nav>{([['gallery','▦','Gallery'],['collections','▤','Collections'],['discover','⌕','Discover'],['import','＋','Import'],['settings','⚙','Settings']] as const).map(([key,icon,label]) =>
        <button key={key} className={view===key?'active':''} aria-current={view===key?'page':undefined} onClick={()=>go(key)} disabled={busy}><span>{icon}</span>{label}</button>)}</nav>
      <div className="sidefoot"><span className="dot"/> Local library<br/><small>Development preview</small></div>
    </aside>
    <main><header><div><div className="eyebrow">FRAME ART MANAGER</div><h1>{displayTitle}</h1><p className="muted">{view==='settings'?'Configure artwork sources and responsible API usage.':view==='discover'?'Explore public-domain museum collections.':view==='collections'?'Organize artwork into reusable groups for display rotations.':view==='gallery'?'Keep the art you love, ready for your next display.':view==='studio'?'Prepare and review display-ready versions.':'Preserve your original, with its attribution and rights information.'}</p></div><button className="primary" disabled={busy} onClick={()=>go(view==='gallery'?'discover':'gallery')}>{view==='gallery'?'Discover artwork':'View gallery'} · {catalog.items.length}</button></header>
    {error&&<div role="alert" className="message error">{error}</div>}
    {notice&&<div role="status" className="message">{notice}</div>}
    {view==='settings'&&<ProviderWorkspace onChanged={()=>{setSearch(null);setSelected(null);void refreshProviders().catch(e=>setError(String(e.message)));}}/>}
    {view==='discover'&&hasProviders!==true&&<div className="empty"><h2>{hasProviders===false?'No artwork provider is enabled':'Loading provider configuration'}</h2><p>Enable an artwork provider in Settings to search.</p><button onClick={()=>go('settings')}>Artwork providers</button></div>}
    {view==='discover'&&hasProviders===true&&<>
      <section className="hero"><div><span className="eyebrow">MUSEUM COLLECTIONS · OPEN ACCESS</span><h2>Find art worth living with.</h2><p>Explore paintings by subject, artist or title. Save verified open-access originals into your own collection.</p></div><div className="frame" aria-hidden="true"/></section>
      <form className="toolbar" onSubmit={e=>{e.preventDefault();browse(query);}}><input aria-label="Search museum" value={query} onChange={e=>setQuery(e.target.value)} maxLength={200} required placeholder="Artist, painting or theme"/><select aria-label="Department" value={scope} onChange={e=>setScope(e.target.value)}><option value="paintings">Paintings</option><option value="all">All departments</option></select><button className="primary" disabled={busy||!selectedProviders.length}>{busy?'Working…':'Search'}</button></form>
      <fieldset className="discovery-sources" disabled={busy}><legend>Search sources</legend><div className="toolbar"><button type="button" onClick={()=>{setChosenProviders(null);setSearch(null);setSelected(null);}}>All enabled</button><button type="button" onClick={()=>{setChosenProviders([]);setSearch(null);setSelected(null);}}>Clear selection</button></div><div className="source-options">{enabled.map(p=><label key={p.policy.id}><input type="checkbox" checked={selectedProviders.some(v=>v.policy.id===p.policy.id)} onChange={e=>toggleProvider(p.policy.id,e.target.checked)}/>{p.policy.name}</label>)}</div>{!selectedProviders.length&&<p className="muted">Select at least one source.</p>}</fieldset>
      <div className="chips">{['Winter landscape','Impressionism','Flowers','Seascape','Still life'].map(term=><button disabled={busy||!selectedProviders.length} key={term} onClick={()=>{setQuery(term);browse(term);}}>{term}</button>)}</div>
      {search?<><div className="section-head"><h2>{active.query}</h2><span className="muted">{interleaveResults(search).length} eligible artwork · {search.filter(p=>!!p.search).length} of {search.length} sources returned results</span></div>
      <div className="discovery-status">{search.map(p=><section key={p.providerId} className="source-status"><strong>{providerName(p.providerId)}</strong>{p.search?<><small>{p.search.result.total} reported matches · page {p.search.result.page+1} · {p.search.result.items.length} eligible</small><small>{p.search.pages.reduce((n,v)=>n+v.inspected,0)} checked · {p.search.pages.reduce((n,v)=>n+v.excluded.length,0)} excluded · {p.search.pages.reduce((n,v)=>n+v.failures.length,0)} failed</small>{p.search.pages.some(v=>v.failures.length>0)&&<p className="muted">Partial results; some object requests failed.</p>}<div className="source-actions"><button disabled={busy||p.page===0} onClick={()=>browsePage(p.providerId,0)}>First page</button>{p.search.pages.some(v=>v.failures.length>0)&&<button disabled={busy} onClick={()=>browsePage(p.providerId,p.page)}>Retry page</button>}<button disabled={busy||p.search.result.nextPage===null} onClick={()=>{if(p.search?.result.nextPage!=null)browsePage(p.providerId,p.search.result.nextPage);}}>Next page →</button></div></>:<><p role="status" className="muted">{p.error}</p><button disabled={busy} onClick={()=>browsePage(p.providerId,p.page)}>Retry source</button></>}</section>)}</div>
      <div className="grid">{interleaveResults(search).map(item=><article key={item.providerId+':'+item.objectId} className="art"><button className="art-image" onClick={()=>setSelected(item)}><img loading="lazy" decoding="async" src={previewUrl(item)} alt={item.title}/></button><div className="info"><h3>{item.title}</h3><p>{item.artist} {item.date&&' · '+item.date}</p><p className="art-source">{providerName(item.providerId)}</p><div className="card-actions"><span className="tag">CC0</span><a href={item.sourceUrl} target="_blank" rel="noreferrer">Museum ↗</a><button className="primary" disabled={busy||isSaved(item)} onClick={()=>save(item)}>{isSaved(item)?'Saved':'Save artwork'}</button></div></div></article>)}</div>
      {!interleaveResults(search).length&&<div className="empty"><h2>{search.every(p=>!p.search)?'No sources returned results':'No eligible artwork on these pages'}</h2><p>Retry a source, try its next page or choose a different search.</p></div>}</>:<div className="empty"><h2>{busy?'Searching selected museums…':'Start exploring'}</h2><p>Search by artist or select a theme above.</p></div>}
    </>}
    {view==='gallery'&&<><div className="stats"><div><strong>{catalog.items.length}</strong>Originals</div><div><strong>{catalog.providerImports.length}</strong>Museum objects</div><div><strong>{catalog.items.filter(a=>['personal','generated'].includes(a.source)).length}</strong>Local imports</div></div>
      <div className="toolbar"><input aria-label="Filter collection" value={filter} onChange={e=>setFilter(e.target.value)} placeholder="Search collection"/><select aria-label="Source" value={source} onChange={e=>setSource(e.target.value)}><option value="">All sources</option>{(providers??[]).map(p=><option key={p.policy.id} value={p.policy.id}>{p.policy.name}</option>)}<option value="personal">Personal</option><option value="generated">Generated</option></select></div>
      <div className="grid">{visible.map(item=><article className="art" key={item.id}><button className="art-image" onClick={()=>setSelected(item)}><img loading="lazy" src={'/api/artwork/'+item.id+'/original'} alt={item.title}/></button><div className="info"><h3>{item.title}</h3><p>{item.artist||'Unknown artist'}</p><div className="card-actions"><span className="tag">{item.license}</span><span>{item.width} × {item.height}</span><button className="primary" onClick={()=>openStudio(item)}>Prepare</button></div></div></article>)}</div>
      {!visible.length&&<div className="empty"><h2>No artwork to display</h2><p>Discover artwork or import a decorative original.</p><button className="primary" onClick={()=>go('discover')}>Explore museum</button> <button onClick={()=>go('import')}>Import file</button></div>}
    </>}
    {view==='collections'&&<CollectionWorkspace artwork={catalog.items} onPrepare={openStudio}/>}
    {view==='studio'&&studio&&<Studio key={studio.id} artwork={studio} onBack={()=>go('gallery')}/>}
    {view==='import'&&<form className="import-form" onSubmit={e=>{
      e.preventDefault(); const form=new FormData(e.currentTarget); if(!file)return;
      const params=new URLSearchParams(); for(const key of ['title','artist','source','license','decorative']) params.set(key,String(form.get(key)??''));
      void execute(async()=>{await api('/api/import?'+params,{method:'POST',headers:{'Content-Type':'application/octet-stream'},body:file}); await refresh();setFile(null);setView('gallery');setNotice('Original imported successfully.');});
    }}><label>Image file<input type="file" accept="image/png,image/jpeg" required onChange={e=>setFile(e.target.files?.[0]??null)}/></label><small>PNG or JPEG, up to 20 MiB. Originals are not modified.</small><label>Title<input name="title" maxLength={500} required/></label><label>Artist<input name="artist" maxLength={500}/></label><label>Source<select name="source"><option value="personal">Personal</option><option value="generated">AI-generated</option></select></label><label>Rights / license<input name="license" placeholder="Unknown if unspecified" maxLength={500}/></label><label className="checkbox"><input type="checkbox" name="decorative" value="yes" required/> This is decorative artwork, not reminder artwork.</label><button className="primary" disabled={busy||!file}>{busy?'Importing…':'Import original'}</button></form>}
    </main>
    {selected&&<div className="overlay" role="dialog" aria-modal="true" aria-label="Artwork details" onClick={()=>setSelected(null)}><div className="detail" onClick={e=>e.stopPropagation()}><button className="close" onClick={()=>setSelected(null)}>Close ×</button><div className="detail-image"><img src={'objectId'in selected?previewUrl(selected):'/api/artwork/'+selected.id+'/original'} alt={selected.title}/></div><h2>{selected.title}</h2><p>{selected.artist} · {selected.license}{'objectId'in selected?' · '+providerName(selected.providerId):''}</p>{'objectId'in selected?<button className="primary" disabled={busy||isSaved(selected)} onClick={()=>save(selected)}>{isSaved(selected)?'Saved':'Save artwork'}</button>:<div className="toolbar"><button className="primary" onClick={()=>openStudio(selected)}>Prepare artwork</button><a href={'/api/artwork/'+selected.id+'/original'} target="_blank" rel="noreferrer">Open original ↗</a></div>}</div></div>}
  </div>;
}

createRoot(document.getElementById('root')!).render(<App/>);
