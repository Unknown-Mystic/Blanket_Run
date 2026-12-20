import { useCallback, useEffect, useState } from 'react';
import { api } from './api.js';

const ITEM = { blanket: 'blankets', jacket: 'jackets', sleeping_bag: 'sleeping bags', socks: 'pairs of socks' };
const describe = (c) => Object.entries(c).map(([k, v]) => `${v} ${ITEM[k]}`).join(', ');

// Deliveries a volunteer says they made to THIS shelter. Confirming one bundle shrinks the matching request.
export default function Incoming({ tick, onChange, notify }) {
  const [items, setItems] = useState([]);
  const load = useCallback(async () => {
    const res = await api.incoming();
    if (res.status === 200) setItems(res.data);
  }, []);
  useEffect(() => { load(); }, [load, tick]);

  const confirm = async (it) => {
    const { status, data } = await api.confirm({ bundleId: it.bundleId });
    notify(status === 200
      ? { kind: 'ok', text: data.note ?? (data.request?.status === 'fulfilled' ? 'Confirmed. That request is now fully met.' : `Confirmed. ${data.applied} fewer needed.`) }
      : { kind: 'warn', text: data.message ?? 'Could not confirm this delivery.' });
    await load();
    onChange();
  };

  if (!items.length) return null;
  return (
    <section className="incoming">
      <h2>Deliveries waiting for you</h2>
      {items.map((it) => (
        <div className="row" key={it.bundleId}>
          <div>
            <p><b>{it.volunteerName ?? 'A volunteer'}</b> says they delivered {describe(it.contents)}</p>
            <p className="muted">
              {it.amountToApply > 0
                ? `Confirming lowers ${ITEM[it.request.itemType]} needed from ${it.request.quantityNeeded} to ${it.remainingAfter}.`
                : 'Confirming will not change your requests (that request is closed or no longer asks for these items).'}
            </p>
          </div>
          <button className="primary" onClick={() => confirm(it)}>Confirm receipt</button>
        </div>
      ))}
    </section>
  );
}
