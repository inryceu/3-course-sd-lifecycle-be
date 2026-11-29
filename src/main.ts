import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { configureApp } from './app.setup';
import { AppConfig } from './config/configuration';

async function bootstrap() {
  const app = await NestFactory.create(AppModule, { rawBody: true });
  const logger = new Logger('Bootstrap');

  const swagger = app.get(ConfigService).getOrThrow<AppConfig>('app').swaggerEnabled;
  const { port, apiPrefix } = configureApp(app, { swagger });

  await app.listen(port);
  logger.log(`BoardSync API running on http://localhost:${port}/${apiPrefix}`);
  if (swagger) logger.log(`Swagger docs at http://localhost:${port}/${apiPrefix}/docs`);
}

void bootstrap();
