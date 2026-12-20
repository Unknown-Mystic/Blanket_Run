import { useEffect, useState } from 'react';
import { fetchAuthSession } from 'aws-amplify/auth';
import App from './App.jsx';

export default function Session({ signOut }) {
  const [user, setUser] = useState(null);
  useEffect(() => {
    fetchAuthSession().then(({ tokens }) => {
      const p = tokens?.idToken?.payload ?? {};
      setUser({ email: p.email, role: p['custom:role'] === 'shelter' ? 'shelter' : 'volunteer', shelterId: p['custom:shelterId'] });
    });
  }, []);
  return user ? <App user={user} signOut={signOut} /> : <p className="empty">Loading your account.</p>;
}
