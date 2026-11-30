import React, { useEffect, useRef, useState } from 'react';
import type { CatalogArtwork } from './catalog.ts';
import type { Derivative, Recipe, Preview, PRESETS } from './preparation.ts';
import { LatestPreview } from './latest-preview.ts';

type Profiles = { presets: typeof PRESETS; defaults: Recipe; maxBytes: number };
async function json<T>(url: string, body?: unknown): Promise<T> {
  const res = await fetch(url, body === undefined ? undefined : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || 'Request failed');
  return data as T;
}
const size = (n: number) => (n / 1048576).toFixed(2) + ' MiB';

export function Studio({ artwork, onBack }: { artwork: CatalogArtwork; onBack: () => void }) {
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [profiles, setProfiles] = useState<Profiles | null>(null);
  const [recipe, setRecipe] = useState<Recipe | null>(null);
  const [items, setItems] = useState<Derivative[]>([]);
  const [temporary, setTemporary] = useState<{ details: Preview; url: string; key: string } | null>(null);
  const [previewState, setPreviewState] = useState<'pending' | 'ready' | 'error'>('pending');
  const [previewError, setPreviewError] = useState('');
  const [retry, setRetry] = useState(0);
  const [loadedUrl, setLoadedUrl] = useState('');
  const scheduler = useRef<LatestPreview<Recipe, { details: Preview; blob: Blob }> | null>(null);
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
    const controller = new LatestPreview<Recipe, { details: Preview; blob: Blob }>(
      async input => {
        const response = await fetch(base + '/prepare/preview', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input) });
        if (!response.ok) throw new Error((await response.json()).error || 'Preview failed');
        const details = JSON.parse(response.headers.get('X-Preparation-Metadata') ?? 'null') as Preview | null;
        if (!details) throw new Error('Missing preview details');
        return { details, blob: await response.blob() };
      },
      (result, input) => {
        setTemporary({ details: result.details, url: URL.createObjectURL(result.blob), key: JSON.stringify(input) });
        setPreviewState('ready'); setPreviewError('');
      },
      failure => { setPreviewState('error'); setPreviewError(failure instanceof Error ? failure.message : String(failure)); },
    );
    scheduler.current = controller;
    return () => { controller.dispose(); scheduler.current = null; };
  }, [base]);
  useEffect(() => {
    if (!recipe || selected) return;
    setPreviewState('pending'); setPreviewError('');
    scheduler.current?.schedule(recipe);
    return () => scheduler.current?.cancel();
  }, [base, recipe, selected, retry]);
  useEffect(() => {
    return () => { if (temporary) URL.revokeObjectURL(temporary.url); };
  }, [temporary]);
  const previewReady = !!temporary && !selected && previewState === 'ready' && temporary.key === JSON.stringify(recipe) && loadedUrl === temporary.url;
  function resetPreview() {
    scheduler.current?.cancel();
    setSelected(null); setPreviewState('pending'); setPreviewError('');
    setNotice(''); setError('');
  }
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
    scheduler.current?.cancel(); setTemporary(null); setSelected(d); setPreviewError('');
  }
  function savePreview(approveNow: boolean) {
    if (!temporary || !previewReady) return;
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
  const shown = selected ?? temporary?.details;
  const previewPending = !selected && (previewState === 'pending' || (previewState === 'ready' && !previewReady));
  return <section className="studio">
    <div className="section-head"><div><div className="eyebrow">PREPARATION STUDIO</div><h2>{artwork.title}</h2><p className="muted">{artwork.artist || 'Unknown artist'} · {artwork.width} × {artwork.height} · {artwork.license}</p></div><button disabled={busy} onClick={onBack}>Back to gallery</button></div>
    {error && <p className="message error" role="alert">{error}</p>}
    {notice && <p role="status" className="message">{notice}</p>}
    <div className="studio-layout">
      <div className="studio-preview">
        <div className="section-head"><h3>{shown ? 'Rendered output' : 'Original artwork'}</h3><span className="tag">{selected ? selected.approved ? 'Approved' : 'Saved draft' : previewReady ? 'Unsaved preview' : previewPending ? 'Updating preview…' : 'Preview unavailable'}</span></div>
        <div className="studio-canvas" aria-busy={previewPending}><img alt={shown ? 'Prepared display preview' : artwork.title} src={selected ? '/api/derivatives/' + selected.id + '/preview' : temporary?.url ?? base + '/original'} onLoad={e=>setLoadedUrl(e.currentTarget.src)} onError={()=>{if(!selected&&temporary){setPreviewState('error');setPreviewError('Unable to display the rendered preview.');}}}/></div>
        {!selected && previewPending && <p className="muted" role="status">Updating preview… {temporary ? 'Showing previous render until the new one is ready.' : ''}</p>}
        {!selected && previewState === 'error' && <div className="message error" role="alert">{previewError}<div><button type="button" disabled={busy} onClick={()=>{resetPreview();setRetry(n=>n+1);}}>Retry preview</button></div></div>}
        {shown ? <><p className="muted">{shown.width} × {shown.height} · JPEG · {size(shown.bytes)} · Quality {shown.quality}</p>
          <p className="muted">Artwork area {shown.imageWidth} × {shown.imageHeight} · Oriented source {shown.sourceWidth} × {shown.sourceHeight}{shown.crop && ' · Source crop ' + shown.crop.width + ' × ' + shown.crop.height}</p>
          {shown.upscaled && <p className="message">Resized from {shown.crop?.width ?? shown.sourceWidth} × {shown.crop?.height ?? shown.sourceHeight} to {shown.imageWidth} × {shown.imageHeight}. Enlarging an image does not add original detail; review sharpness before approval.</p>}
          <div className="toolbar">{selected?.approved ? <><a className="download-link" href={'/api/derivatives/' + selected.id + '/download'}>Download approved JPEG</a><button disabled={busy} onClick={() => approve(false)}>Revoke approval</button></> : selected ? <button disabled={busy} onClick={()=>removeDraft(selected)}>Delete draft</button> : null}</div></> : <p className="muted">The preview updates automatically. Nothing is stored until you approve or save a draft.</p>}

      </div>
      {profiles && recipe && <form className="studio-controls" onSubmit={e => { e.preventDefault(); if (selected && !selected.approved) approve(true); else if (!selected && previewReady) savePreview(true); }}>
        <h3>Output settings</h3>
        <fieldset disabled={busy}>
          <label>Display preset<select value={profiles.presets.find(p=>p.width===recipe.width&&p.height===recipe.height)?.id ?? 'custom'} onChange={e => { const p=profiles.presets.find(p=>p.id===e.target.value); if(p){setRecipe({...recipe,width:p.width,height:p.height,border:Math.min(recipe.border,Math.floor((Math.min(p.width,p.height)-64)/2)),matteEdges:null});resetPreview();}else if(e.target.value==='custom'){setAdvancedOpen(true);} }}><option value="custom">Custom dimensions (advanced)</option>{profiles.presets.map(p=><option key={p.id} value={p.id}>{p.label} · {p.width} × {p.height}</option>)}</select></label>

          <label>Composition<select value={recipe.fit} onChange={e=>change('fit',e.target.value as Recipe['fit'])}><option value="contain">Preserve composition (matte)</option><option value="cover">Crop to fill</option></select></label>
          <label>Zoom · {(recipe.zoom / 100).toFixed(2)}×<input type="range" min={100} max={300} step={1} value={recipe.zoom} onChange={e=>change('zoom',Number(e.target.value))}/></label>

          <label>Horizontal placement · {recipe.x}%<input type="range" min={0} max={100} value={recipe.x} onChange={e=>change('x',Number(e.target.value))}/></label>
          <label>Vertical placement · {recipe.y}%<input type="range" min={0} max={100} value={recipe.y} onChange={e=>change('y',Number(e.target.value))}/></label>
          <div className="studio-group"><h4>Matte</h4><label>Matte color<input type="color" value={recipe.matte} onChange={e=>change('matte',e.target.value)}/></label>
          {recipe.matteEdges===null && <label>Border (px)<input type="number" min={0} max={Math.max(0,Math.floor((Math.min(recipe.width,recipe.height)-64)/2))} required value={recipe.border} onChange={e=>change('border',Number(e.target.value))}/></label>}
          <details className="studio-group"><summary>Independent matte edges{recipe.matteEdges!==null ? " · enabled" : ""}</summary>
            <label className="checkbox"><input type="checkbox" checked={recipe.matteEdges!==null} onChange={e=>change('matteEdges',e.target.checked?{left:recipe.border,right:recipe.border,top:recipe.border,bottom:recipe.border}:null)}/> Adjust each edge separately</label>
            {recipe.matteEdges && <div className="studio-pair">{(['left','right','top','bottom'] as const).map(edge=><label key={edge}>{edge} (px)<input type="number" min={0} max={Math.max(0,(edge==='left'||edge==='right'?recipe.width:recipe.height)-64)} required value={recipe.matteEdges![edge]} onChange={e=>change('matteEdges',{...recipe.matteEdges!,[edge]:Number(e.target.value)})}/></label>)}</div>}
          </details></div>
          <details className="studio-group"><summary>Trim original edges{Object.values(recipe.trim).some(n=>n!==0) ? " · adjusted" : ""}</summary><p className="muted">Remove photographed frames, uneven edges or unwanted borders before fitting.</p><div className="studio-pair">{(['left','right','top','bottom'] as const).map(edge=><label key={edge}>{edge}<input type="number" min={0} max={45} required value={recipe.trim[edge]} onChange={e=>change('trim',{...recipe.trim,[edge]:Number(e.target.value)})}/></label>)}</div><button type="button" onClick={()=>change('trim',{left:0,right:0,top:0,bottom:0})}>Reset trim</button></details>
          <details className="studio-group" open={advancedOpen} onToggle={e=>setAdvancedOpen(e.currentTarget.open)}><summary>Advanced output settings{!recipe.allowUpscale||recipe.grayscale||recipe.quality!==92 ? " · adjusted" : ""}</summary>
          <div className="studio-pair"><label>Width<input type="number" min={64} max={4096} required value={recipe.width} onChange={e=>{const width=Number(e.target.value);setRecipe({...recipe,width,border:Math.max(0,Math.min(recipe.border,Math.floor((Math.min(width,recipe.height)-64)/2))),matteEdges:null});resetPreview();}}/></label><label>Height<input type="number" min={64} max={4096} required value={recipe.height} onChange={e=>{const height=Number(e.target.value);setRecipe({...recipe,height,border:Math.max(0,Math.min(recipe.border,Math.floor((Math.min(recipe.width,height)-64)/2))),matteEdges:null});resetPreview();}}/></label></div>
          <label>JPEG quality · {recipe.quality}<input type="range" min={60} max={100} value={recipe.quality} onChange={e=>change('quality',Number(e.target.value))}/></label>
          <label className="checkbox"><input type="checkbox" checked={recipe.grayscale} onChange={e=>change('grayscale',e.target.checked)}/> Grayscale</label>
          <label className="checkbox"><input type="checkbox" checked={!recipe.allowUpscale} onChange={e=>change('allowUpscale',!e.target.checked)}/> Preserve source pixel dimensions (no enlargement)</label>
          <p className="muted">Artwork is resized to the selected display by default. Preserving source pixels instead can add padding or prevent a full-screen crop. Maximum {size(profiles.maxBytes)} per output.</p>
          </details>
          <div className="studio-approval">
            <button className="primary" type="submit" disabled={busy || (selected ? selected.approved : !previewReady)}>{busy?'Saving…':selected?.approved?'Version approved':previewPending?'Updating preview…':'Approve this version'}</button>
            {!selected && <button type="button" disabled={busy || !previewReady} onClick={()=>savePreview(false)}>Save draft instead</button>}
          </div>
        </fieldset>
      </form>}
    </div>
    <div className="section-head"><h3>Prepared versions</h3><span className="muted">{items.length} saved</span></div>
    {items.length === 0 ? <p className="muted">No prepared versions yet.</p> : <div className="version-list">{items.map(d=><button key={d.id} disabled={busy} className={selected?.id===d.id?'active':''} onClick={()=>{scheduler.current?.cancel();setRecipe(d.recipe);setTemporary(null);setSelected(d);setError('');setPreviewError('');setNotice('');}}><img src={'/api/derivatives/'+d.id+'/preview'} alt=""/><span>{d.width} × {d.height}<small>{d.recipe.fit === 'cover' ? 'Crop' : 'Matte'} · {size(d.bytes)} · {d.approved?'Approved':'Draft'}</small></span></button>)}</div>}
  </section>;
}
