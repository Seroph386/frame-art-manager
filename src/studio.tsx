import React, { useEffect, useState } from 'react';
import type { CatalogArtwork } from './catalog.ts';
import type { Derivative, Recipe, PRESETS } from './preparation.ts';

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
  const [selected, setSelected] = useState<Derivative | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const base = '/api/artwork/' + artwork.id;
  useEffect(() => {
    let active = true;
    Promise.all([json<Profiles>('/api/preparation/profiles'), json<{items: Derivative[]}>(base + '/derivatives')])
      .then(([p,d]) => { if (active) { setProfiles(p); setRecipe(p.defaults); setItems(d.items); } })
      .catch(e => { if (active) setError(String(e.message)); });
    return () => { active = false; };
  }, [base]);
  function change<K extends keyof Recipe>(key: K, value: Recipe[K]) {
    setRecipe(r => r ? { ...r, [key]: value } : r);
    setSelected(null);
  }
  async function run(work: () => Promise<void>) {
    if (busy) return;
    setError(''); setBusy(true);
    try { await work(); } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  }
  function remember(d: Derivative) {
    setItems(prev => [d, ...prev.filter(item => item.id !== d.id)]);
    setSelected(d);
  }
  function prepare() {
    if (recipe) void run(async () => remember(await json<Derivative>(base + '/prepare', recipe)));
  }
  function approve(approved: boolean) {
    if (selected) void run(async () => remember(await json<Derivative>('/api/derivatives/' + selected.id + '/approval', { approved })));
  }
  return <section className="studio">
    <div className="section-head"><div><div className="eyebrow">PREPARATION STUDIO</div><h2>{artwork.title}</h2><p className="muted">{artwork.artist || 'Unknown artist'} · {artwork.width} × {artwork.height} · {artwork.license}</p></div><button disabled={busy} onClick={onBack}>Back to gallery</button></div>
    {error && <p className="message error" role="alert">{error}</p>}
    <div className="studio-layout">
      <div className="studio-preview">
        <div className="section-head"><h3>{selected ? 'Rendered output' : 'Original artwork'}</h3><span className="tag">{selected ? selected.approved ? 'Approved' : 'Draft' : 'Unmodified'}</span></div>
        <div className="studio-canvas"><img alt={selected ? 'Prepared display preview' : artwork.title} src={selected ? '/api/derivatives/' + selected.id + '/preview' : base + '/original'}/></div>
        {selected ? <><p className="muted">{selected.width} × {selected.height} · JPEG · {size(selected.bytes)} · Quality {selected.quality}</p><p className="muted">Artwork area {selected.imageWidth} × {selected.imageHeight} · Oriented source {selected.sourceWidth} × {selected.sourceHeight}</p><div className="toolbar">{selected.approved ? <><a className="download-link" href={'/api/derivatives/' + selected.id + '/download'}>Download approved JPEG</a><button disabled={busy} onClick={() => approve(false)}>Revoke approval</button></> : <button className="primary" disabled={busy} onClick={() => approve(true)}>Approve this version</button>}</div></> : <p className="muted">Generate a preview to inspect the exact output. The original is never altered.</p>}
      </div>
      {profiles && recipe && <form className="studio-controls" onSubmit={e => { e.preventDefault(); prepare(); }}>
        <h3>Output settings</h3>
        <fieldset disabled={busy}>
          <label>Display preset<select value={profiles.presets.find(p=>p.width===recipe.width&&p.height===recipe.height)?.id ?? 'custom'} onChange={e => { const p=profiles.presets.find(p=>p.id===e.target.value); if(p){setRecipe({...recipe,width:p.width,height:p.height,border:Math.min(recipe.border,Math.floor((Math.min(p.width,p.height)-64)/2))});setSelected(null);} }}><option value="custom">Custom dimensions</option>{profiles.presets.map(p=><option key={p.id} value={p.id}>{p.label} · {p.width} × {p.height}</option>)}</select></label>
          <div className="studio-pair"><label>Width<input type="number" min={64} max={4096} required value={recipe.width} onChange={e=>change('width',Number(e.target.value))}/></label><label>Height<input type="number" min={64} max={4096} required value={recipe.height} onChange={e=>change('height',Number(e.target.value))}/></label></div>
          <label>Composition<select value={recipe.fit} onChange={e=>change('fit',e.target.value as Recipe['fit'])}><option value="contain">Preserve composition (matte)</option><option value="cover">Crop to fill</option></select></label>
          <label>Horizontal placement · {recipe.x}%<input type="range" min={0} max={100} value={recipe.x} onChange={e=>change('x',Number(e.target.value))}/></label>
          <label>Vertical placement · {recipe.y}%<input type="range" min={0} max={100} value={recipe.y} onChange={e=>change('y',Number(e.target.value))}/></label>
          <div className="studio-pair"><label>Matte color<input type="color" value={recipe.matte} onChange={e=>change('matte',e.target.value)}/></label><label>Border (px)<input type="number" min={0} max={Math.max(0,Math.floor((Math.min(recipe.width,recipe.height)-64)/2))} required value={recipe.border} onChange={e=>change('border',Number(e.target.value))}/></label></div>
          <label>JPEG quality · {recipe.quality}<input type="range" min={60} max={100} value={recipe.quality} onChange={e=>change('quality',Number(e.target.value))}/></label>
          <label className="checkbox"><input type="checkbox" checked={recipe.grayscale} onChange={e=>change('grayscale',e.target.checked)}/> Grayscale</label>
          <p className="muted">No upscaling. Smaller originals retain their pixel dimensions in preserve mode. Crop mode requires sufficient source resolution. Maximum {size(profiles.maxBytes)} per output.</p>
          <button className="primary" disabled={busy}>{busy?'Preparing…':'Generate draft preview'}</button>
        </fieldset>
      </form>}
    </div>
    <div className="section-head"><h3>Prepared versions</h3><span className="muted">{items.length} saved</span></div>
    {items.length === 0 ? <p className="muted">No prepared versions yet.</p> : <div className="version-list">{items.map(d=><button key={d.id} disabled={busy} className={selected?.id===d.id?'active':''} onClick={()=>{setRecipe(d.recipe);setSelected(d);setError('');}}><img src={'/api/derivatives/'+d.id+'/preview'} alt=""/><span>{d.width} × {d.height}<small>{d.recipe.fit === 'cover' ? 'Crop' : 'Matte'} · {size(d.bytes)} · {d.approved?'Approved':'Draft'}</small></span></button>)}</div>}
  </section>;
}
