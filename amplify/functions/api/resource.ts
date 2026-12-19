import { defineFunction } from '@aws-amplify/backend';

export const api = defineFunction({
  name: 'blanket-run-api',
  entry: './handler.js',
  runtime: 22,
  timeoutSeconds: 15,
});
