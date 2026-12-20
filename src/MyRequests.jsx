import { useCallback, useEffect, useState } from 'react';
import { api } from './api.js';
import Incoming from './Incoming.jsx';

const ITEMS = { blanket: 'Blankets', jacket: 'Jackets', sleeping_bag: 'Sleeping bags', socks: 'Pairs of socks' };
const URGENCY = { 1: 'Low', 2: 'Some need', 3: 'Needed soon', 4: 'Urgent', 5: 'Critical' };
const NEW_REQUEST = { itemType: 'blanket', quantityNeeded: 20, urgency: 3 };

function RequestForm({ initial, submitLabel, onSubmit, onCancel }) {
  const [f, setF] = useState(initial);
  const set = (key) => (e) => setF((prev) => ({ ...prev, [key]: e.target.value }));
  const submit = (e) => {
    e.preventDefault();
    onSubmit({ itemType: f.itemType, quantityNeeded: Number(f.quantityNeeded), urgency: Number(f.urgency) });
  };
  return (
    <form className="reqform" onSubmit={submit}>
      <label>What you need
        <select value={f.itemType} onChange={set('itemType')}>
          {Object.entries(ITEMS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </select>
      </label>
      <label>How many
        <input type="number" min="1" max="1000" required value={f.quantityNeeded} onChange={set('quantityNeeded')} />
      </label>
      <label>Urgency
        <select value={f.urgency} onChange={set('urgency')}>
          {[1, 2, 3, 4, 5].map((n) => <option key={n} value={n}>{n} - {URGENCY[n]}</option>)}
        </select>
      </label>
      <div className="actions">
        <button className="primary" type="submit">{submitLabel}</button>
        {onCancel && <button type="button" onClick={onCancel}>Discard</button>}
      </div>
    </form>
  );
}

// A shelter's own requests. The server decides who you are (from your login), so you can only ever touch your own.
export default function MyRequests({ tick, onChange, notify }) {
  const [items, setItems] = useState([]);
  const [editing, setEditing] = useState(null);
  const [adding, setAdding] = useState(false);

  const load = useCallback(async () => {
    const res = await api.myRequests();
    if (res.status === 200) setItems(res.data);
  }, []);
  useEffect(() => { load(); }, [load, tick]);

  const run = async (call, okText) => {
    const { status, data } = await call;
    notify(status === 200 ? { kind: 'ok', text: okText } : { kind: 'warn', text: data.message ?? 'Something went wrong.' });
    setEditing(null);
    setAdding(false);
    await load();
    onChange();
  };

  const save = (r, fields) => {
    // Send only what really changed: every save bumps the version and shows volunteers a "needs changed" notice.
    const changes = Object.fromEntries(Object.entries(fields).filter(([k, v]) => r[k] !== v));
    if (!Object.keys(changes).length) return setEditing(null);
    return run(api.updateRequest({ requestId: r.id, expectedVersion: r.version, changes }),
      'Request updated. Volunteers already on the way will see a notice.');
  };
  const setStatus = (r, status, okText) => run(api.updateRequest({ requestId: r.id, expectedVersion: r.version, changes: { status } }), okText);
  const cancel = (r) => window.confirm('Cancel this request? Volunteers already on the way will be told.')
    && setStatus(r, 'cancelled', 'Request cancelled.');

  return (
    <>
      <Incoming tick={tick} onChange={onChange} notify={notify} />
      <div className="newbar">
        {adding
          ? <RequestForm initial={NEW_REQUEST} submitLabel="Post request" onCancel={() => setAdding(false)}
              onSubmit={(fields) => run(api.createRequest(fields), 'Request posted. Volunteers can see it now.')} />
          : <button className="primary" onClick={() => setAdding(true)}>Post a new request</button>}
      </div>

      {items.length === 0 && <p className="empty">You have no requests yet. Post one so volunteers know what you need.</p>}

      {items.map((r) => (
        <section className={`myreq ${r.status}`} key={r.id}>
          {editing === r.id
            ? <RequestForm initial={r} submitLabel="Save changes" onCancel={() => setEditing(null)} onSubmit={(fields) => save(r, fields)} />
            : (
              <>
                <div>
                  <h2>{r.status === 'fulfilled' ? `All ${ITEMS[r.itemType].toLowerCase()} received` : `${r.quantityNeeded} ${ITEMS[r.itemType].toLowerCase()} still needed`}</h2>
                  <p className="muted">Urgency {r.urgency} of 5, {URGENCY[r.urgency].toLowerCase()}{r.quantityReceived > 0 && `, ${r.quantityReceived} received so far`} <span className={`status ${r.status}`}>{r.status}</span></p>
                </div>
                {r.status === 'open' && (
                  <div className="actions">
                    <button onClick={() => setEditing(r.id)}>Edit</button>
                    <button onClick={() => cancel(r)}>Cancel request</button>
                  </div>
                )}
              </>
            )}
        </section>
      ))}
    </>
  );
}
