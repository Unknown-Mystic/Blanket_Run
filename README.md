# Blanket Run

Winter donations pile up in one place while shelters run out in another. Blanket Run lets volunteers claim a bundle of donated items and matches it to the closest shelter that needs it most, without spreadsheets or group chats.

**Demo video:**
**Live app:**

## Who it's for:

- **Volunteers** collect the bundled items from a list of collection points and deliver the items to the shelter that needs it the most.
- **Shelters** request the items that they need and maintain a count of what has arrived.

## What it does:

**Volunteers**
- See collection points with the current stock and the available bundles.
- Claim a bundle and get matched to the nearest shelter that needs it the most.
- Track claimed bundles under 'My pickups' and mark them as delivered.
- Receive suggestions on reroute in case the shelters change their request or another volunteer claims the bundle first.

**Shelters**
- Post, Edit and Cancel requests.
- Post the item, quantity and how urgently it's needed.
- Get a notification when a volunteer marks a bundle as delivered. 

## Where AWS Comes in:

1. **Two volunteers claim the same bundle:** Claiming is a single DynamoDB transaction. It checks that the bundle is still `available` and only then flips it to `claimed`, so exactly one volunteer wins. The other gets a 409 and the next closest bundle.
2. **A shelter's need changes mid-route:** Every request carries a version, and a claim remembers the version and a snapshot of the request it was matched to. A stale edit is rejected with a 409. The volunteer's pickup shows a "needs changed" banner with what changed and a suggested reroute and delivery goes to the suggested shelter instead.

| Service | purpose |
|---|---|
| **Amazon DynamoDB** | Five tables (collection points, bundles, shelter requests, claims, shelters). Conditional writes and transactions make claims and version checks atomic. |
| **Amazon Cognito** | Sign-up and login. The ID token carries the user's role (`volunteer` or `shelter`) and shelter ID. |
| **AWS Lambda** | One function behind a Function URL is the whole API. It verifies the token, enforces roles and runs the business logic. |
| **AWS Amplify (Gen 2)** | Defines the backend as code (`amplify/`) and hosts the React frontend. |

## Installation: 

Needs Node 22. Deploying your own copy also needs an AWS account and the AWS CLI.

### Try it without AWS

```
npm install
```
Add `VITE_USE_MOCK=1` to a `.env` file, then:
```
npm run dev
```
This runs on a built-in mock backend. Open `/?v=alice` and `/?v=bob` in two windows to play two volunteers, or `/?role=shelter` for the shelter pages.

### Deploy on AWS

```
npm install
npx ampx sandbox
```
This creates Cognito, DynamoDB and Lambda in your AWS account and writes `amplify_outputs.json`. Remove `VITE_USE_MOCK` from `.env`, then load the sample data and create test users:

1. Set `AWS_REGION` and the five table names (`COLLECTION_POINTS_TABLE`, `BUNDLES_TABLE`, `SHELTER_REQUESTS_TABLE`, `CLAIMS_TABLE`, `SHELTERS_TABLE`) from `amplify_outputs.json`, then run `node amplify/scripts/seed.js`.
2. Create users with `aws cognito-idp admin-create-user`. Shelter accounts need `custom:role=shelter` and `custom:shelterId` (for example `sh-01`).
3. Run `npm run dev` and sign in.

When you're done, `npx ampx sandbox delete` removes everything.

The sample data is fictional and centered on a placeholder city. To change it, edit `CENTER` in `amplify/scripts/seed.js` and `src/mock.js`, and `HOME` in `src/App.jsx`.

## Tests

`amplify/test/collision.test.js` runs the API against a local DynamoDB with a fake identity provider. It covers authentication and roles, a spoofed `volunteerId`, the claim collision, version checks, the needs-changed banner, delivery, notifications, multi-item bundles, auto-fulfilment, and shelter ownership.
```
cd amplify
# start DynamoDB Local, then:
export DYNAMODB_ENDPOINT=http://localhost:8000
node scripts/createTables.js
node test/collision.test.js
```
The simultaneous-claim checks are only meaningful on DynamoDB Local or real DynamoDB. Some emulators (for example moto) are not atomic under concurrent requests and can show extra winners.

## Project structure

```
amplify/
  backend.ts                 tables, permissions, Function URL, Cognito wiring
  auth/resource.ts           Cognito user pool and custom attributes
  functions/api/handler.js   Lambda entry point (verifies the token)
  functions/api/src/         router, claim, deliver, confirm, requests, listings, helpers
  scripts/                   seed and local table creation
  test/                      collision and flow tests
src/
  App.jsx, MyRequests.jsx, Notifications.jsx, ImpactBanner.jsx, Session.jsx
  api.js                     API client (attaches the token)
  mock.js                    in-memory backend for offline development
```

## Limitations

- The volunteer location is a fixed demo point, and the seed data is fictional.
- Deliveries are self-reported by the volunteer. There is no shelter sign-off step, so a false report would reduce a shelter's counts.
- Volunteers are not yet notified off-screen. Amazon SNS or SES could push a message when a shelter's need changes.
