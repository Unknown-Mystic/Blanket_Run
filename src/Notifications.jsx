import { useCallback, useEffect, useState } from 'react';
import { api } from './api.js';

const ITEM = { blanket: 'blankets', jacket: 'jackets', sleeping_bag: 'sleeping bags', socks: 'pairs of socks' };
const describe = (c) => Object.entries(c).map(([k, v]) => `${v} ${ITEM[k]}`).join(', ');

// A shelter's delivery notifications. Nothing to confirm: your request counts already went down when the volunteer delivered.
export default function Notifications({ tick, onChange }) {
  const [items, setItems] = useState([]);
  const load = useCallback(async () => {
    const res = await api.notifications();
    if (res.status === 200) setItems(res.data);
  }, []);
  useEffect(() => { load(); }, [load, tick]);

  const unseen = items.filter((i) => !i.seen).length;
  const markRead = async () => { await api.markSeen(); await load(); onChange(); };

  if (!items.length) return null;
  return (
    <section className="incoming">
      <div className="notehead">
        <h2>Deliveries received{unseen > 0 && <span className="badge alert">{unseen} new</span>}</h2>
        {unseen > 0 && <button onClick={markRead}>Mark all as read</button>}
      </div>
      {items.map((it) => (
        <div className={`note ${it.seen ? '' : 'new'}`} key={it.bundleId}>
          <p><b>{it.volunteerName ?? 'A volunteer'}</b> delivered {describe(it.contents)}</p>
          <p className="muted">
            {it.effects.length
              ? `Your requests now show: ${it.effects.map((e) => `${ITEM[e.itemType]} needed ${e.from} to ${e.to}${e.fulfilled ? ' (met)' : ''}`).join(', ')}.`
              : 'None of these items matched an open request, so your counts did not change.'}{' '}
            {new Date(it.deliveredAt).toLocaleString()}
          </p>
        </div>
      ))}
    </section>
  );
}
