import { useCallback, useEffect, useRef, useState } from 'react';
import { api, MOCK } from './api.js';
import MyRequests from './MyRequests.jsx';

const HOME = { lat: 40.7128, lng: -74.006 }; // volunteer location; swap for navigator.geolocation
const ITEM = { blanket: 'blankets', jacket: 'jackets', sleeping_bag: 'sleeping bags', socks: 'pairs of socks' };
const describe = (contents) => Object.entries(contents).map(([k, v]) => `${v} ${ITEM[k]}`).join(', ');
const FIELD = { itemType: 'needs', quantityNeeded: 'quantity', urgency: 'urgency', status: 'status' };
const show = (f, v) => (f === 'itemType' ? ITEM[v] ?? v : v);

export default function App({ user, signOut }) {
  const isShelter = user.role === 'shelter';
  const canDemoEdit = MOCK || user.shelterId === 'sh-01'; // Harbor Light owns req-demo
  const [tab, setTab] = useState(isShelter ? 'requests' : 'points');
  const [points, setPoints] = useState([]);
  const [reqs, setReqs] = useState([]);
  const [pickups, setPickups] = useState([]);
  const [impact, setImpact] = useState({ items: 0, shelters: 0 });
  const [toast, setToast] = useState(null);
  const [live, setLive] = useState(true);
  const [tick, setTick] = useState(0); // bumps on each refresh so the shelter page reloads too
  const signOutRef = useRef(signOut);
  signOutRef.current = signOut;

  const refresh = useCallback(async () => {
    const res = await Promise.all(isShelter ? [api.requests(HOME), api.impact()] : [api.points(), api.requests(HOME), api.myPickups(), api.impact()]);
    if (res.some((r) => r.status === 401)) return signOutRef.current?.(); // session expired
    if (res.some((r) => r.status !== 200)) return;
    if (isShelter) { setReqs(res[0].data); setImpact(res[1].data); setTick((t) => t + 1); return; }
    setPoints(res[0].data); setReqs(res[1].data); setPickups(res[2].data.pickups); setImpact(res[3].data);
  }, [isShelter]);

  useEffect(() => { refresh(); }, [refresh]);
  useEffect(() => (live ? api.subscribe(refresh) : undefined), [live, refresh]);
  useEffect(() => {
    if (toast?.kind !== 'ok') return undefined;
    const t = setTimeout(() => setToast(null), 4000);
    return () => clearTimeout(t);
  }, [toast]);

  const claim = async (bundleId) => {
    const { status, data } = await api.claim({ bundleId });
    if (status === 200) setToast({ kind: 'ok', text: `Claimed. Deliver to ${data.targetShelter?.shelterName ?? 'any shelter that needs it'}.` });
    else setToast({ kind: 'warn', text: data.message ?? 'Could not claim that bundle.', suggestion: data.suggestion });
    refresh();
  };
  const deliver = async (pk) => {
    // If the shelter's need changed, deliver to the suggested reroute instead of the original match.
    const { status, data } = await api.deliver({ bundleId: pk.claim.bundleId, requestId: pk.needsChanged ? pk.suggestedReroute?.id : undefined });
    setToast(status === 200
      ? { kind: 'ok', text: `Marked as delivered. ${data.shelterName ?? 'The shelter'} will confirm receipt, then it counts toward the impact total.` }
      : { kind: 'warn', text: data.message ?? 'Could not mark this as delivered.' });
    refresh();
  };

  // Demo control: Harbor Light changes its need while a volunteer is en route.
  const demoRequest = reqs.find((x) => x.request.id === 'req-demo')?.request;
  const shelterChanges = async () => {
    if (!demoRequest) return;
    const toBags = demoRequest.itemType === 'blanket';
    const { status, data } = await api.updateRequest({ requestId: demoRequest.id, expectedVersion: demoRequest.version,
      changes: toBags ? { itemType: 'sleeping_bag', quantityNeeded: 15 } : { itemType: 'blanket', quantityNeeded: 40 } });
    if (status !== 200) setToast({ kind: 'warn', text: data.message ?? 'Could not update the request.' });
    refresh();
  };

  const alerts = pickups.filter((p) => p.needsChanged).length;
  const tabs = isShelter ? [['requests', 'My requests'], ['needs', 'Shelter needs']] : [['points', 'Collection points'], ['needs', 'Shelter needs'], ['mine', 'My pickups']];

  return (
    <>
      <header>
        <div className="band" />
        <div className="top">
          <div>
            <h1>Blanket Run</h1>
            <p className="who">{user.email} <span className="role">{user.role}</span></p>
            {signOut && <button className="signout" onClick={signOut}>Sign out</button>}
          </div>
          {isShelter ? (
            <p className="impact" aria-label="Your shelter so far">
              <strong>{impact.mine?.received ?? 0}</strong> items received
              <strong>{impact.mine?.stillNeeded ?? 0}</strong> still needed
            </p>
          ) : (
            <p className="impact" aria-label="Impact so far">
              <strong>{impact.items ?? 0}</strong> items delivered
              <strong>{impact.shelters ?? 0}</strong> {impact.shelters === 1 ? 'shelter' : 'shelters'} supported
            </p>
          )}
        </div>
      </header>

      <nav className="tabs" aria-label="Screens">
        {tabs.map(([id, text]) => (
          <button key={id} aria-current={tab === id} onClick={() => setTab(id)}>
            {text}{id === 'requests' && impact.mine?.awaiting > 0 && <span className="badge alert">{impact.mine.awaiting}</span>}
            {id === 'mine' && pickups.length > 0 && <span className={`badge ${alerts ? 'alert' : ''}`}>{pickups.length}</span>}
          </button>
        ))}
      </nav>

      <main>
        {tab === 'requests' && <MyRequests tick={tick} onChange={refresh} notify={setToast} />}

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
          : pickups.map((pk) => pk.awaitingConfirmation ? (
            <section className="pickup" key={pk.claim.bundleId}>
              <h2>{pk.bundle?.collectionPointName}</h2>
              <p>{describe(pk.bundle?.contents ?? {})}</p>
              <p className="muted">Delivered. Waiting for {pk.shelterName ?? 'the shelter'} to confirm. The impact total updates once they do.</p>
            </section>
          ) : (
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
              <button className="primary" onClick={() => deliver(pk)}>Mark delivered</button>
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
        {canDemoEdit && <button onClick={shelterChanges}>Harbor Light changes what it needs</button>}
        {MOCK && <button onClick={() => { api.reset(); refresh(); }}>Reset demo data</button>}
      </details>
    </>
  );
}
