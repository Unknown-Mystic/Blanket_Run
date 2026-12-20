import { useEffect, useState } from 'react';
import { api } from './api.js';

// Shown above the sign-in / sign-up forms. Totals only, fetched without a login.
export default function ImpactBanner() {
  const [stats, setStats] = useState(null);
  useEffect(() => {
    api.publicImpact().then((r) => r.status === 200 && setStats(r.data)).catch(() => {}); // if it fails, show nothing
  }, []);
  return (
    <div className="loginhero">
      <div className="band" />
      <h1>Blanket Run</h1>
      <p>Donated blankets and jackets, claimed by volunteers and delivered to shelters that need them.</p>
      {stats && (
        <p className="impact">
          <strong>{stats.items}</strong> items delivered
          <strong>{stats.shelters}</strong> {stats.shelters === 1 ? 'shelter' : 'shelters'} supported
        </p>
      )}
    </div>
  );
}
