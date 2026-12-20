import { createRoot } from 'react-dom/client';
import { Amplify } from 'aws-amplify';
import { Authenticator } from '@aws-amplify/ui-react';
import '@aws-amplify/ui-react/styles.css';
import outputs from './outputs.js';
import { MOCK } from './api.js';
import App from './App.jsx';
import Session from './Session.jsx';
import ImpactBanner from './ImpactBanner.jsx';
import './styles.css';

// Mock mode (no API URL, or VITE_USE_MOCK=1) skips login so the UI can be developed offline.
if (!MOCK) Amplify.configure(outputs);

createRoot(document.getElementById('root')).render(
  MOCK ? (
    <App user={{ email: 'mock mode', role: new URLSearchParams(location.search).get('role') === 'shelter' ? 'shelter' : 'volunteer', shelterId: 'sh-01' }} />
  ) : (
    <Authenticator components={{ Header: ImpactBanner }}>{({ signOut }) => <Session signOut={signOut} />}</Authenticator>
  ),
);
