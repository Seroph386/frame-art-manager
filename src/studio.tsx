import React, { useEffect, useState } from 'react';
import type { CatalogArtwork } from './catalog.ts';
import type { Derivative, Recipe, Preview, PRESETS } from './preparation.ts';

type Profiles = { presets: typeof PRESETS; defaults: Recipe; maxBytes: number };
async function json<T>(url: string, body?: unknown): Promise<T> {
  const res = await fetch(url, body === undefined ? undefined : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || 'Request failed');
  return data as T;
}
const size = (n: number) => (n / 1048576).toFixed(2) + ' MiB';

export function Studio({ artwork, onBack }: { artwork: CatalogArtwork; onBack: () => void }) {
  const [profiles, setProfiles] = useState<Profiles | null>(null);
  const [recipe, setRecipe] = useState<Recipe | null>(null);
  const [items, setItems] = useState<Derivative[]>([]);
  const [temporary, setTemporary] = useState<{ details: Preview; url: string } | null>(null);
  const [selected, setSelected] = useState<Derivative | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const base = '/api/artwork/' + artwork.id;
  useEffect(() => {
    let active = true;
    Promise.all([json<Profiles>('/api/preparation/profiles'), json<{items: Derivative[]}>(base + '/derivatives')])
      .then(([p,d]) => { if (active) { setProfiles(p); setRecipe(p.defaults); setItems(d.items); } })
      .catch(e => { if (active) setError(String(e.message)); });
    return () => { active = false; };
  }, [base]);
  useEffect(() => {
    return () => { if (temporary) URL.revokeObjectURL(temporary.url); };
  }, [temporary]);
  function resetPreview() { setTemporary(null); setSelected(null); }
  function change<K extends keyof Recipe>(key: K, value: Recipe[K]) {
    setRecipe(r => r ? { ...r, [key]: value } : r);
    resetPreview();
  }
  async function run(work: () => Promise<void>) {
    if (busy) return;
    setError(''); setNotice(''); setBusy(true);
    try { await work(); } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  }
  function remember(d: Derivative) {
    setItems(prev => [d, ...prev.filter(item => item.id !== d.id)]);
    setTemporary(null); setSelected(d);
  }
  function prepare() {
    if (!recipe) return;
    void run(async () => {
      const response = await fetch(base + '/prepare/preview', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(recipe) });
      if (!response.ok) throw new Error((await response.json()).error || 'Preview failed');
      const details = JSON.parse(response.headers.get('X-Preparation-Metadata') ?? 'null') as Preview | null;
      if (!details) throw new Error('Missing preview details');
      const blob = await response.blob();
      setSelected(null); setTemporary({ details, url: URL.createObjectURL(blob) });
    });
  }
  function savePreview(approveNow: boolean) {
    if (!temporary) return;
    void run(async () => {
      const saved = await json<Derivative>(base + '/prepare', { recipe: temporary.details.recipe, sha256: temporary.details.sha256 });
      remember(saved);
      if (approveNow && !saved.approved) remember(await json<Derivative>('/api/derivatives/' + saved.id + '/approval', { approved: true }));
      setNotice(approveNow ? 'Version saved and approved.' : 'Draft saved.');
    });
  }
  function removeDraft(d: Derivative) {
    if (!window.confirm('Delete this unapproved prepared version? The original and other versions will be kept.')) return;
    void run(async () => {
      const response = await fetch('/api/derivatives/' + d.id, { method: 'DELETE' });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || 'Unable to delete draft');
      setItems(prev => prev.filter(item => item.id !== d.id));
      if (selected?.id === d.id) setSelected(null);
      setNotice(result.cleanupWarning ?? 'Draft deleted.');
    });
  }
  function approve(approved: boolean) {
    if (selected) void run(async () => remember(await json<Derivative>('/api/derivatives/' + selected.id + '/approval', { approved })));
  }
  const shown = temporary?.details ?? selected;
  return <section className="studio">
    <div className="section-head"><div><div className="eyebrow">PREPARATION STUDIO</div><h2>{artwork.title}</h2><p className="muted">{artwork.artist || 'Unknown artist'} · {artwork.width} × {artwork.height} · {artwork.license}</p></div><button disabled={busy} onClick={onBack}>Back to gallery</button></div>
    {error && <p className="message error" role="alert">{error}</p>}
    {notice && <p role="status" className="message">{notice}</p>}
    <div className="studio-layout">
      <div className="studio-preview">
        <div className="section-head"><h3>{shown ? 'Rendered output' : 'Original artwork'}</h3><span className="tag">{temporary ? 'Unsaved preview' : selected ? selected.approved ? 'Approved' : 'Saved draft' : 'Unmodified'}</span></div>
        <div className="studio-canvas"><img alt={shown ? 'Prepared display preview' : artwork.title} src={temporary?.url ?? (selected ? '/api/derivatives/' + selected.id + '/preview' : base + '/original')}/></div>
        {shown ? <><p className="muted">{shown.width} × {shown.height} · JPEG · {size(shown.bytes)} · Quality {shown.quality}</p>
          <p className="muted">Artwork area {shown.imageWidth} × {shown.imageHeight} · Oriented source {shown.sourceWidth} × {shown.sourceHeight}{shown.crop && ' · Source crop ' + shown.crop.width + ' × ' + shown.crop.height}</p>
          {shown.upscaled && <p className="message">Upscaling is enabled for this preview. Check fine detail before approval.</p>}
          <div className="toolbar">{temporary ? <><button className="primary" disabled={busy} onClick={()=>savePreview(true)}>Save &amp; approve</button><button disabled={busy} onClick={()=>savePreview(false)}>Save draft</button><button disabled={busy} onClick={()=>setTemporary(null)}>Discard preview</button></> : selected?.approved ? <><a className="download-link" href={'/api/derivatives/' + selected.id + '/download'}>Download approved JPEG</a><button disabled={busy} onClick={() => approve(false)}>Revoke approval</button></> : selected ? <><button className="primary" disabled={busy} onClick={() => approve(true)}>Approve this version</button><button disabled={busy} onClick={()=>removeDraft(selected)}>Delete draft</button></> : null}</div></> : <p className="muted">Generate a preview to inspect the exact output. Nothing is stored until you save it.</p>}
      </div>
      {profiles && recipe && <form className="studio-controls" onSubmit={e => { e.preventDefault(); prepare(); }}>
        <h3>Output settings</h3>
        <fieldset disabled={busy}>
          <label>Display preset<select value={profiles.presets.find(p=>p.width===recipe.width&&p.height===recipe.height)?.id ?? 'custom'} onChange={e => { const p=profiles.presets.find(p=>p.id===e.target.value); if(p){setRecipe({...recipe,width:p.width,height:p.height,border:Math.min(recipe.border,Math.floor((Math.min(p.width,p.height)-64)/2)),matteEdges:null});resetPreview();} }}><option value="custom">Custom dimensions</option>{profiles.presets.map(p=><option key={p.id} value={p.id}>{p.label} · {p.width} × {p.height}</option>)}</select></label>
          <div className="studio-pair"><label>Width<input type="number" min={64} max={4096} required value={recipe.width} onChange={e=>{const width=Number(e.target.value);setRecipe({...recipe,width,border:Math.max(0,Math.min(recipe.border,Math.floor((Math.min(width,recipe.height)-64)/2))),matteEdges:null});resetPreview();}}/></label><label>Height<input type="number" min={64} max={4096} required value={recipe.height} onChange={e=>{const height=Number(e.target.value);setRecipe({...recipe,height,border:Math.max(0,Math.min(recipe.border,Math.floor((Math.min(recipe.width,height)-64)/2))),matteEdges:null});resetPreview();}}/></label></div>
          <label>Composition<select value={recipe.fit} onChange={e=>change('fit',e.target.value as Recipe['fit'])}><option value="contain">Preserve composition (matte)</option><option value="cover">Crop to fill</option></select></label>
          <label>Zoom · {(recipe.zoom / 100).toFixed(2)}×<input type="range" min={100} max={300} step={1} value={recipe.zoom} onChange={e=>change('zoom',Number(e.target.value))}/></label>
          <div className="studio-group"><h4>Trim original edges (%)</h4><p className="muted">Remove photographed frames, uneven edges or unwanted borders before fitting.</p><div className="studio-pair">{(['left','right','top','bottom'] as const).map(edge=><label key={edge}>{edge}<input type="number" min={0} max={45} required value={recipe.trim[edge]} onChange={e=>change('trim',{...recipe.trim,[edge]:Number(e.target.value)})}/></label>)}</div><button type="button" onClick={()=>change('trim',{left:0,right:0,top:0,bottom:0})}>Reset trim</button></div>
          <label>Horizontal placement · {recipe.x}%<input type="range" min={0} max={100} value={recipe.x} onChange={e=>change('x',Number(e.target.value))}/></label>
          <label>Vertical placement · {recipe.y}%<input type="range" min={0} max={100} value={recipe.y} onChange={e=>change('y',Number(e.target.value))}/></label>
          <div className="studio-group"><h4>Matte</h4><label>Matte color<input type="color" value={recipe.matte} onChange={e=>change('matte',e.target.value)}/></label>
          <label className="checkbox"><input type="checkbox" checked={recipe.matteEdges!==null} onChange={e=>change('matteEdges',e.target.checked?{left:recipe.border,right:recipe.border,top:recipe.border,bottom:recipe.border}:null)}/> Independent edge widths</label>
          {recipe.matteEdges ? <div className="studio-pair">{(['left','right','top','bottom'] as const).map(edge=><label key={edge}>{edge} (px)<input type="number" min={0} max={Math.max(0,(edge==='left'||edge==='right'?recipe.width:recipe.height)-64)} required value={recipe.matteEdges![edge]} onChange={e=>change('matteEdges',{...recipe.matteEdges!,[edge]:Number(e.target.value)})}/></label>)}</div> : <label>Uniform border (px)<input type="number" min={0} max={Math.max(0,Math.floor((Math.min(recipe.width,recipe.height)-64)/2))} required value={recipe.border} onChange={e=>change('border',Number(e.target.value))}/></label>}</div>
          <label>JPEG quality · {recipe.quality}<input type="range" min={60} max={100} value={recipe.quality} onChange={e=>change('quality',Number(e.target.value))}/></label>
          <label className="checkbox"><input type="checkbox" checked={recipe.grayscale} onChange={e=>change('grayscale',e.target.checked)}/> Grayscale</label>
          <label className="checkbox"><input type="checkbox" checked={recipe.allowUpscale} onChange={e=>change('allowUpscale',e.target.checked)}/> Allow upscaling when needed</label>
          <p className="muted">By default, no upscaling. Smaller originals retain their pixel dimensions in preserve mode. Crop mode requires sufficient source resolution. Maximum {size(profiles.maxBytes)} per output.</p>
          <button className="primary" disabled={busy}>{busy?'Preparing…':'Generate preview'}</button>
        </fieldset>
      </form>}
    </div>
    <div className="section-head"><h3>Prepared versions</h3><span className="muted">{items.length} saved</span></div>
    {items.length === 0 ? <p className="muted">No prepared versions yet.</p> : <div className="version-list">{items.map(d=><button key={d.id} disabled={busy} className={selected?.id===d.id?'active':''} onClick={()=>{setRecipe(d.recipe);setTemporary(null);setSelected(d);setError('');}}><img src={'/api/derivatives/'+d.id+'/preview'} alt=""/><span>{d.width} × {d.height}<small>{d.recipe.fit === 'cover' ? 'Crop' : 'Matte'} · {size(d.bytes)} · {d.approved?'Approved':'Draft'}</small></span></button>)}</div>}
  </section>;
}
