import React, { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { CatalogArtwork } from './catalog.ts';
import type { DiscoveryResult, ProviderArtwork as Artwork } from './providers.ts';
import type { ProviderGateway } from './provider-gateway.ts';
import { Studio } from './studio.tsx';
import { CollectionWorkspace } from './collection-workspace.tsx';
import { ProviderWorkspace } from './provider-workspace.tsx';
import './ui.css';

type Search = DiscoveryResult;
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
  const [providerId,setProviderId]=useState('met');
  const enabled=providers?.filter(p=>p.settings.enabled&&p.configured)??[];
  const activeProvider=enabled.find(p=>p.policy.id===providerId)??enabled[0];
  const metEnabled=providers===null?null:!!activeProvider;
  const refreshProviders=async()=>setProviders((await api<{items:ProviderStatus[]}>('/api/providers')).items);
  const [view, setView] = useState<View>('discover');
  const [catalog, setCatalog] = useState<Catalog>({ items: [], savedMetIds: [], providerImports:[] });
  const [query, setQuery] = useState('winter landscape');
  const [scope, setScope] = useState('paintings');
  const [active, setActive] = useState({ query: '', scope: 'paintings' });
  const [search, setSearch] = useState<Search | null>(null);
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
  function browse(term: string, department = scope, page = 0) {
    if(!activeProvider)return;
    void execute(async () => {
      const result = await api<Search>('/api/discover?' + new URLSearchParams({ q: term, scope: department, page: String(page), provider:activeProvider.policy.id }));
      setActive({ query: term, scope: department }); setSearch(result);
    });
  }
  const isSaved=(id:number)=>catalog.providerImports.some(p=>p.provider_id===activeProvider?.policy.id&&p.object_id===String(id));
  const previewUrl=(id:number)=>'/api/discover/'+id+'/preview?provider='+encodeURIComponent(activeProvider?.policy.id??'met');
  function save(item: Artwork) {
    if(!activeProvider)return;
    void execute(async () => {
      await api('/api/discover/' + item.objectId + '/save?provider='+encodeURIComponent(activeProvider?.policy.id??'met'), { method: 'POST' });
      await refresh(); setNotice('Saved original to your gallery.');
    });
  }
  function openStudio(item: CatalogArtwork) { setStudio(item); setSelected(null); setView('studio'); setError(''); setNotice(''); }
  function go(next: View) { setStudio(null); setView(next); setSelected(null); setError(''); setNotice(''); }
  const visible = catalog.items.filter(a => (!source || a.source === source) && (a.title + ' ' + a.artist).toLowerCase().includes(filter.toLowerCase()));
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
    {view==='discover'&&metEnabled!==true&&<div className="empty"><h2>{metEnabled===false?'No artwork provider is enabled':'Loading provider configuration'}</h2><p>Enable an artwork provider in Settings to search.</p><button onClick={()=>go('settings')}>Artwork providers</button></div>}
    {view==='discover'&&metEnabled===true&&<>
      <section className="hero"><div><span className="eyebrow">{activeProvider?.policy.name} · OPEN ACCESS</span><h2>Find art worth living with.</h2><p>Explore paintings by subject, artist or title. Save verified open-access originals into your own collection.</p></div><div className="frame" aria-hidden="true"/></section>
      <form className="toolbar" onSubmit={e=>{e.preventDefault();browse(query);}}><input aria-label="Search museum" value={query} onChange={e=>setQuery(e.target.value)} maxLength={200} required placeholder="Artist, painting or theme"/><select aria-label="Artwork provider" value={activeProvider?.policy.id??""} disabled={busy} onChange={e=>{setProviderId(e.target.value);setSearch(null);setSelected(null);}}>{enabled.map(p=><option key={p.policy.id} value={p.policy.id}>{p.policy.name}</option>)}</select><select aria-label="Department" value={scope} onChange={e=>setScope(e.target.value)}><option value="paintings">Paintings</option><option value="all">All departments</option></select><button className="primary" disabled={busy}>{busy?'Working…':'Search'}</button></form>
      <div className="chips">{['Winter landscape','Impressionism','Flowers','Seascape','Still life'].map(term=><button disabled={busy} key={term} onClick={()=>{setQuery(term);browse(term);}}>{term}</button>)}</div>
      {search?<><div className="section-head"><h2>{active.query}</h2><span className="muted">{search.result.total} raw matches · {search.result.items.length} eligible on page {search.result.page+1}</span></div>
      <p className="muted">Checked {search.pages.reduce((n,p)=>n+p.inspected,0)} records across {search.pages.length} page(s). {search.pages.reduce((n,p)=>n+p.excluded.length,0)} excluded; {search.pages.reduce((n,p)=>n+p.failures.length,0)} request failures.</p>
      {search.pages.some(p=>p.failures.length>0)&&<p className="message error">Some object requests failed. Results may be incomplete.</p>}
      <div className="grid">{search.result.items.map(item=><article key={item.objectId} className="art"><button className="art-image" onClick={()=>setSelected(item)}><img loading="lazy" decoding="async" src={previewUrl(item.objectId)} alt={item.title}/></button><div className="info"><h3>{item.title}</h3><p>{item.artist} {item.date&&' · '+item.date}</p><div className="card-actions"><span className="tag">CC0</span><a href={item.sourceUrl} target="_blank" rel="noreferrer">Museum ↗</a><button className="primary" disabled={busy||isSaved(item.objectId)} onClick={()=>save(item)}>{catalog.savedMetIds.includes(item.objectId)?'Saved':'Save artwork'}</button></div></div></article>)}</div>
      {!search.result.items.length&&<div className="empty"><h2>No eligible artwork on these pages</h2><p>Try the next page or a different search.</p></div>}
      <div className="pagination"><button disabled={busy||search.pages[0].page===0} onClick={()=>browse(active.query,active.scope,0)}>First page</button><span>Page {search.result.page+1}</span><button disabled={busy||search.result.nextPage===null} onClick={()=>{if(search.result.nextPage!==null)browse(active.query,active.scope,search.result.nextPage);}}>Next results →</button></div></>:<div className="empty"><h2>Start exploring</h2><p>Search by artist or select a theme above.</p></div>}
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
    {selected&&<div className="overlay" role="dialog" aria-modal="true" aria-label="Artwork details" onClick={()=>setSelected(null)}><div className="detail" onClick={e=>e.stopPropagation()}><button className="close" onClick={()=>setSelected(null)}>Close ×</button><div className="detail-image"><img src={'objectId'in selected?previewUrl(selected.objectId):'/api/artwork/'+selected.id+'/original'} alt={selected.title}/></div><h2>{selected.title}</h2><p>{selected.artist} · {selected.license}</p>{'objectId'in selected?<button className="primary" disabled={busy||isSaved(selected.objectId)} onClick={()=>save(selected)}>{catalog.savedMetIds.includes(selected.objectId)?'Saved':'Save artwork'}</button>:<div className="toolbar"><button className="primary" onClick={()=>openStudio(selected)}>Prepare artwork</button><a href={'/api/artwork/'+selected.id+'/original'} target="_blank" rel="noreferrer">Open original ↗</a></div>}</div></div>}
  </div>;
}

createRoot(document.getElementById('root')!).render(<App/>);
