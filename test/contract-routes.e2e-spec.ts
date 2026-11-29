import { readFileSync } from 'fs';
import { join } from 'path';
import { INestApplication } from '@nestjs/common';
import { parse } from 'yaml';
import { createTestApp, PREFIX } from './helpers';

interface ExpressLayer {
  route?: { path: string; methods: Record<string, boolean> };
}

const METHODS = ['get', 'put', 'post', 'patch', 'delete'];

// Every operation in docs/api/openapi.yaml must be served, and every served route documented:
// a client generated from the contract must never get a 404 for a documented operation.
describe('OpenAPI route parity (e2e)', () => {
  let app: INestApplication;

  beforeAll(async () => {
    app = await createTestApp();
  });

  afterAll(async () => {
    await app.close();
  });

  it('serves exactly the operations the contract documents', () => {
    const spec = parse(readFileSync(join(__dirname, '../docs/api/openapi.yaml'), 'utf8')) as {
      paths: Record<string, Record<string, unknown>>;
    };
    const documented = Object.entries(spec.paths).flatMap(([path, item]) =>
      Object.keys(item)
        .filter((method) => METHODS.includes(method))
        .map((method) => `${method.toUpperCase()} ${path}`),
    );

    const stack = (app.getHttpAdapter().getInstance() as { _router: { stack: ExpressLayer[] } })
      ._router.stack;
    const served = stack.flatMap(({ route }) =>
      route?.path.startsWith(`${PREFIX}/`)
        ? Object.keys(route.methods).map(
            (method) =>
              `${method.toUpperCase()} ${route.path.slice(PREFIX.length).replace(/:(\w+)/g, '{$1}')}`,
          )
        : [],
    );

    expect([...new Set(served)].sort()).toEqual([...new Set(documented)].sort());
  });
});
