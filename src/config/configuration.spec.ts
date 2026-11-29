import { appConfig } from './configuration';

describe('appConfig', () => {
  const saved = { ...process.env };
  afterEach(() => {
    process.env = { ...saved };
  });

  const swaggerEnabled = (nodeEnv: string, flag?: string) => {
    process.env['NODE_ENV'] = nodeEnv;
    if (flag === undefined) delete process.env['SWAGGER_ENABLED'];
    else process.env['SWAGGER_ENABLED'] = flag;
    return appConfig().swaggerEnabled;
  };

  it.each([
    ['development', undefined, true],
    ['test', undefined, true],
    ['production', undefined, false],
    ['production', 'true', true],
    ['development', 'false', false],
  ])('NODE_ENV=%s SWAGGER_ENABLED=%s serves Swagger UI: %s', (nodeEnv, flag, expected) => {
    expect(swaggerEnabled(nodeEnv, flag)).toBe(expected);
  });
});
