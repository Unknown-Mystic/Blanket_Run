import { useCallback, useEffect, useState } from 'react';
import { api, MOCK } from './api.js';

// Open the app as /?v=alice and /?v=bob in two windows to play two volunteers.
const NAMES = ['Alice', 'Bob', 'Priya', 'Mateo', 'Chen', 'Fatima'];
const WHO = (() => {
  const n = new URLSearchParams(location.search).get('v') ?? sessionStorage.getItem('who') ?? NAMES[Math.floor(Math.random() * NAMES.length)];
  sessionStorage.setItem('who', n);
  return n;
})();
const VID = `vol-${WHO.toLowerCase()}`;
const HOME = { lat: 40.7128, lng: -74.006 }; // volunteer location; swap for navigator.geolocation
const ITEM = { blanket: 'blankets', jacket: 'jackets', sleeping_bag: 'sleeping bags', socks: 'pairs of socks' };
const describe = (contents) => Object.entries(contents).map(([k, v]) => `${v} ${ITEM[k]}`).join(', ');
const FIELD = { itemType: 'needs', quantityNeeded: 'quantity', urgency: 'urgency', status: 'status' };
const show = (f, v) => (f === 'itemType' ? ITEM[v] ?? v : v);

export default function App() {
  const [tab, setTab] = useState('points');
  const [points, setPoints] = useState([]);
  const [reqs, setReqs] = useState([]);
  const [pickups, setPickups] = useState([]);
  const [impact, setImpact] = useState({ blankets: 0, shelters: 0 });
  const [toast, setToast] = useState(null);
  const [live, setLive] = useState(true);

  const refresh = useCallback(async () => {
    const [p, r, m, i] = await Promise.all([api.points(), api.requests(HOME), api.myPickups({ volunteerId: VID }), api.impact()]);
    setPoints(p.data); setReqs(r.data); setPickups(m.data.pickups); setImpact(i.data);
  }, []);

  useEffect(() => { refresh(); }, [refresh]);
  useEffect(() => (live ? api.subscribe(refresh) : undefined), [live, refresh]);
  useEffect(() => {
    if (toast?.kind !== 'ok') return undefined;
    const t = setTimeout(() => setToast(null), 4000);
    return () => clearTimeout(t);
  }, [toast]);

  const claim = async (bundleId) => {
    const { status, data } = await api.claim({ bundleId, volunteerId: VID });
    if (status === 200) setToast({ kind: 'ok', text: `Claimed. Deliver to ${data.targetShelter?.shelterName ?? 'any shelter that needs it'}.` });
    else setToast({ kind: 'warn', text: data.message ?? 'Could not claim that bundle.', suggestion: data.suggestion });
    refresh();
  };
  const deliver = async (bundleId) => { await api.deliver({ bundleId, volunteerId: VID }); setToast({ kind: 'ok', text: 'Marked as delivered. Thank you.' }); refresh(); };

  // Demo control: the shelter changes its need while a volunteer is en route.
  const demoRequest = reqs.find((x) => x.request.id === 'req-demo')?.request;
  const shelterChanges = async () => {
    if (!demoRequest) return;
    const toBags = demoRequest.itemType === 'blanket';
    await api.updateRequest({ requestId: demoRequest.id, expectedVersion: demoRequest.version,
      changes: toBags ? { itemType: 'sleeping_bag', quantityNeeded: 15 } : { itemType: 'blanket', quantityNeeded: 40 } });
    refresh();
  };

  const alerts = pickups.filter((p) => p.needsChanged).length;

  return (
    <>
      <header>
        <div className="band" />
        <div className="top">
          <div>
            <h1>Blanket Run</h1>
            <p className="who">Volunteering as {WHO}</p>
          </div>
          <p className="impact" aria-label="Impact so far">
            <strong>{impact.blankets}</strong> blankets delivered
            <strong>{impact.shelters}</strong> {impact.shelters === 1 ? 'shelter' : 'shelters'} supported
          </p>
        </div>
      </header>

      <nav className="tabs" aria-label="Screens">
        {[['points', 'Collection points'], ['needs', 'Shelter needs'], ['mine', 'My pickups']].map(([id, text]) => (
          <button key={id} aria-current={tab === id} onClick={() => setTab(id)}>
            {text}{id === 'mine' && pickups.length > 0 && <span className={`badge ${alerts ? 'alert' : ''}`}>{pickups.length}</span>}
          </button>
        ))}
      </nav>

      <main>
        {tab === 'points' && points.map((p) => (
          <section className="point" key={p.id}>
            <h2>{p.name}</h2>
            <p className="stock">{Object.keys(p.stock).length ? Object.entries(p.stock).map(([k, v]) => <span key={k}><b>{v}</b> {ITEM[k]}</span>) : 'Nothing in stock'}</p>
            {p.bundles.map((b) => (
              <div className="row" key={b.id}>
                <span>{describe(b.contents)}</span>
                <button className="primary" onClick={() => claim(b.id)}>Claim bundle</button>
              </div>
            ))}
          </section>
        ))}

        {tab === 'needs' && reqs.map(({ request: r, distanceKm }) => (
          <section className="need" key={r.id}>
            <span className={`urgency u${r.urgency}`} title={`Urgency ${r.urgency} of 5`}>{r.urgency}</span>
            <div>
              <h2>{r.shelterName}</h2>
              <p>Needs <b>{r.quantityNeeded}</b> {ITEM[r.itemType]}</p>
            </div>
            <p className="dist">{distanceKm} km away</p>
          </section>
        ))}

        {tab === 'mine' && (pickups.length === 0
          ? <p className="empty">You have no pickups yet. Claim a bundle from Collection points and it will show up here.</p>
          : pickups.map((pk) => (
            <section className="pickup" key={pk.claim.bundleId}>
              {pk.needsChanged && (
                <div className="banner" role="alert">
                  <b>Needs changed.</b> {pk.targetRequest?.shelterName ?? 'The shelter'} now wants{' '}
                  {pk.changes.map((c) => `${FIELD[c.field] ?? c.field} ${show(c.field, c.from)} to ${show(c.field, c.to)}`).join(', ')}.
                  {pk.suggestedReroute
                    ? <> Suggested reroute: <b>{pk.suggestedReroute.shelterName}</b>, {pk.suggestedReroute.distanceKm} km from pickup.</>
                    : ' No other shelter needs this bundle right now.'}
                </div>
              )}
              <h2>{pk.bundle.collectionPointName}</h2>
              <p>{describe(pk.bundle.contents)}</p>
              {!pk.needsChanged && pk.targetRequest && <p className="muted">Deliver to {pk.targetRequest.shelterName}</p>}
              <button className="primary" onClick={() => deliver(pk.claim.bundleId)}>Mark delivered</button>
            </section>
          )))}
      </main>

      {toast && (
        <div className={`toast ${toast.kind}`} role="status">
          <span>{toast.text}</span>
          {toast.suggestion && <button className="primary" onClick={() => claim(toast.suggestion.bundle.id)}>
            Claim {toast.suggestion.bundle.collectionPointName} ({toast.suggestion.distanceKm} km)</button>}
          <button onClick={() => setToast(null)}>Dismiss</button>
        </div>
      )}

      <details className="demo">
        <summary>Demo controls</summary>
        <label><input type="checkbox" checked={live} onChange={(e) => setLive(e.target.checked)} /> Live updates (turn off to simulate a laggy screen, then claim the same bundle in both windows)</label>
        <button onClick={shelterChanges}>Harbor Light changes what it needs</button>
        {MOCK && <button onClick={() => { api.reset(); refresh(); }}>Reset demo data</button>}
      </details>
    </>
  );
}
