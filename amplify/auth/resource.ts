import { defineAuth } from '@aws-amplify/backend';

export const auth = defineAuth({
  loginWith: { email: true },
  // Custom attributes can never be removed once deployed, so both are added now.
  userAttributes: {
    'custom:role': { dataType: 'String', mutable: true },      // "volunteer" | "shelter" (missing = volunteer)
    'custom:shelterId': { dataType: 'String', mutable: true }, // e.g. "sh-01", set only on shelter accounts
  },
});
