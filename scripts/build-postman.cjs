/**
 * Converts docs/openapi.json into a Postman collection (docs/PaySplit.postman_collection.json).
 * Run `npm run openapi` first.  usage: npm run postman
 *
 * The collection uses two variables you set in Postman:
 *   baseUrl      e.g. http://localhost:3000 or your deployed URL
 *   accessToken  from POST /auth/signin (the "Sign in" request saves it automatically)
 * Money-moving requests send a fresh Idempotency-Key ({{$guid}}) each time.
 */
const { readFileSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');
const Converter = require('openapi-to-postmanv2');

const spec = readFileSync(join(__dirname, '..', 'docs', 'openapi.json'), 'utf8');

Converter.convert(
  { type: 'string', data: spec },
  { folderStrategy: 'Tags', requestParametersResolution: 'Example', includeAuthInfoInExample: false },
  (err, result) => {
    if (err || !result.result) {
      console.error(err ?? result.reason);
      process.exit(1);
    }
    const collection = result.output[0].data;
    collection.info.name = 'PaySplit API';
    collection.variable = [
      { key: 'baseUrl', value: 'http://localhost:3000' },
      { key: 'accessToken', value: '' },
      { key: 'refreshToken', value: '' },
    ];
    collection.auth = { type: 'bearer', bearer: [{ key: 'token', value: '{{accessToken}}', type: 'string' }] };

    const visit = (items) => {
      for (const item of items) {
        if (item.item) {
          visit(item.item);
          continue;
        }
        const req = item.request;
        req.url.host = ['{{baseUrl}}'];
        delete req.auth; // inherit the collection's bearer auth
        for (const h of req.header ?? []) {
          if (h.key === 'Idempotency-Key') {
            h.value = '{{$guid}}';
            h.disabled = false;
          }
        }
        const path = '/' + (req.url.path ?? []).join('/');
        if (req.method === 'POST' && (path === '/auth/signin' || path === '/auth/refresh')) {
          item.event = [
            {
              listen: 'test',
              script: {
                type: 'text/javascript',
                exec: [
                  'const b = pm.response.json();',
                  "if (b.accessToken) pm.collectionVariables.set('accessToken', b.accessToken);",
                  "if (b.refreshToken) pm.collectionVariables.set('refreshToken', b.refreshToken);",
                ],
              },
            },
          ];
        }
      }
    };
    visit(collection.item);
    const out = join(__dirname, '..', 'docs', 'PaySplit.postman_collection.json');
    writeFileSync(out, JSON.stringify(collection, null, 2) + '\n');
    console.log(`Wrote ${out}`);
  },
);
