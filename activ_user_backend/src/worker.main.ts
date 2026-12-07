import "reflect-metadata";
import { Logger } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { FinancialWorkerModule } from "./financial-worker/financial-worker.module";

async function bootstrap() {
  const app = await NestFactory.createApplicationContext(
    FinancialWorkerModule,
    {
      logger: ["log", "error", "warn"],
    },
  );
  app.enableShutdownHooks();
  let closing = false;
  const shutdown = async (signal: string) => {
    if (closing) return;
    closing = true;
    Logger.log(`Received ${signal}; draining financial worker`, "Bootstrap");
    await app.close();
  };
  process.once("SIGTERM", () => void shutdown("SIGTERM"));
  process.once("SIGINT", () => void shutdown("SIGINT"));
}

void bootstrap().catch((error) => {
  Logger.error(
    error instanceof Error ? error.stack : String(error),
    "Bootstrap",
  );
  process.exitCode = 1;
});
